// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test, Vm} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ILeanSphincsVerifier} from "../src/verifier/ILeanSphincsVerifier.sol";
import {LeanSphincsVerifier} from "../src/verifier/LeanSphincsVerifier.sol";
import {
    KeyGenCase,
    KnownAnswer,
    LeanSphincsFixtures,
    SignCase,
    VerifyCase
} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsOneLeafKey} from "./fixtures/leansphincs/LeanSphincsOneLeafKey.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks LeanSphincsVerifier input for input against the executable specification and the leanVM signer's CLI.
contract LeanSphincsDiffTest is Test, LeanSphincsFixtures {
    struct Input {
        bytes32 publicKey;
        bytes32 message;
        bytes sig;
    }

    string private constant SIGNER = "cache/cargo/release/lean-sphincs-signer";
    int32 private constant SIGNER_REJECTS = 2;
    uint256 private constant PUBLIC_KEY_LENGTH = 32;
    uint256 private constant MESSAGE_LENGTH = 32;
    uint256 private constant SIGNATURE_LENGTH = 7740;
    uint256 private constant BYTES32_VERIFY_CASES = 24;
    uint256 private constant NON_CANONICAL_SIGNATURE_OFFSET = 0x80;
    uint256 private constant NODE_LENGTH = 16;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 64;
    uint256 private constant LAYERS = 3;
    uint256 private constant FORS_START = 16;
    uint256 private constant FORS_TREES = 24;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant FORS_OPENING_LENGTH = (1 + FORS_HEIGHT) * NODE_LENGTH;
    uint256 private constant BOTTOM_LAYER_START = 4240;
    uint256 private constant MIDDLE_LAYER_START = 5396;
    uint256 private constant TOP_LAYER_START = 6552;
    uint256 private constant BOTTOM_HEIGHT = 8;
    uint256 private constant MIDDLE_HEIGHT = 8;
    uint256 private constant TOP_HEIGHT = 10;
    uint256 private constant WOTS_SIGNATURE_LENGTH = COUNTER_LENGTH + CHAINS * NODE_LENGTH;
    uint256 private constant BOTTOM_LAYER_LENGTH = WOTS_SIGNATURE_LENGTH + BOTTOM_HEIGHT * NODE_LENGTH;
    uint256 private constant RANDOMIZER_AND_FORS_NODES = 1 + FORS_TREES * (1 + FORS_HEIGHT);
    uint256 private constant NODES =
        RANDOMIZER_AND_FORS_NODES + LAYERS * CHAINS + BOTTOM_HEIGHT + MIDDLE_HEIGHT + TOP_HEIGHT;
    uint256 private constant MUTATION_KINDS = 7;
    uint256 private constant MUTATIONS_PER_SIGNATURE = 2 * MUTATION_KINDS;
    uint256 private constant MAX_CHANGED_BYTES = 16;
    uint256 private constant MAX_OVERWRITTEN_BYTES = 256;
    uint256 private constant SECTION_SWAPS = 3;
    uint256 private constant VALUE_CHANGES = 3;
    uint256 private constant RANDOM_SIGNATURES_PER_RUN = 16;
    uint256 private constant GAS_SAMPLES = 128;
    uint256 private constant ADMISSIBLE_SIGNATURE_GAS_CEILING = 77_973;
    uint256 private constant EARLY_REJECT_GAS_CEILING = 39_000;

    uint32 private constant ONE_LEAF_NEXT_ADMISSIBLE_TOP_COUNTER = 44340;
    bytes16 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED = 0x1e044cedccf1b0dd4d06b5a06035aa0a;
    bytes16 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_RANDOMIZER = bytes16(uint128(585));
    uint32 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_BOTTOM_COUNTER = 2466;
    uint32 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_MIDDLE_COUNTER = 75964;
    bytes16 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_MIDDLE_ROOT = 0x98b0e188bd051e749359f181eee8e9bb;
    uint32 private constant ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_TOP_COUNTER = 3638;
    bytes16 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED = 0x9e044cedccf1b0dd4d06b5a06035aa0b;
    bytes16 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_RANDOMIZER = bytes16(uint128(1082));
    uint32 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_BOTTOM_COUNTER = 473;
    uint32 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_MIDDLE_COUNTER = 8545;
    bytes16 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_MIDDLE_ROOT = 0x35939b61d72062fd08a6e280a49fec63;
    uint32 private constant ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_TOP_COUNTER = 3656;

    ILeanSphincsVerifier private verifier;
    LeanSphincsSpec private spec;

    modifier skippedUnderCoverage() {
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage), "coverage builds without the optimizer");
        _;
    }

    function setUp() public {
        verifier = new LeanSphincsVerifier();
        spec = new LeanSphincsSpec();
    }

    function test_signer_reproducesEveryKeyGenCase() public {
        KeyGenCase[] memory cases = keyGenCases();
        for (uint256 i; i < cases.length; ++i) {
            KeyGenCase memory c = cases[i];
            Vm.FfiResult memory result = signerKeyGen(c.seed);
            assertEq(result.exitCode, c.rejected ? SIGNER_REJECTS : int32(0), c.name);
            assertEq(result.stdout, c.publicKey, c.name);
        }
    }

    function test_signer_reproducesEverySignCase() public {
        SignCase[] memory cases = signCases();
        for (uint256 i; i < cases.length; ++i) {
            SignCase memory c = cases[i];
            Vm.FfiResult memory result = signerSign(c.seed, c.message);
            assertEq(result.exitCode, c.rejected ? SIGNER_REJECTS : int32(0), c.name);
            assertEq(result.stdout, c.signature, c.name);
        }
    }

    function test_verify_allThreeGiveEveryVerifyCaseItsVerdict() public {
        vm.pauseGasMetering();
        VerifyCase[] memory cases = verifyCases();
        uint256 checked;
        for (uint256 i; i < cases.length; ++i) {
            VerifyCase memory c = cases[i];
            (bool rejected, bool accepted) = signerVerdict(c.publicKey, c.message, c.signature);
            assertEq(rejected, c.rejected, c.name);
            assertEq(accepted, c.verifies, c.name);
            if (c.publicKey.length != PUBLIC_KEY_LENGTH || c.message.length != MESSAGE_LENGTH) continue;
            assertEq(verifies(bytes32(c.publicKey), bytes32(c.message), c.signature), c.verifies, c.name);
            assertEq(spec.verify(bytes32(c.publicKey), bytes32(c.message), c.signature), c.verifies, c.name);
            ++checked;
        }
        assertEq(checked, BYTES32_VERIFY_CASES);
    }

    function test_verify_allThreeAcceptTheOneLeafKeySignature() public {
        assertAllThreeGive(oneLeafInput(LeanSphincsOneLeafKey.TOP_COUNTER), true);
    }

    function test_verify_allThreeAcceptTheOneLeafKeySignatureUnderTheNextAdmissibleTopCounter() public {
        assertAllThreeGive(oneLeafInput(ONE_LEAF_NEXT_ADMISSIBLE_TOP_COUNTER), true);
    }

    function test_verify_allThreeRejectTheOneLeafKeySignatureWhoseTopCodewordSumsTo127() public {
        assertAllThreeGive(oneLeafInput(LeanSphincsOneLeafKey.TOP_COUNTER_SUM_127), false);
    }

    function test_verify_allThreeRejectTheOneLeafKeySignatureWhoseTopCodewordSumsTo129() public {
        assertAllThreeGive(oneLeafInput(LeanSphincsOneLeafKey.TOP_COUNTER_SUM_129), false);
    }

    function test_verify_allThreeRejectTheOneLeafKeySignatureWithoutTrailingZeroBytes() public {
        Input memory input = oneLeafInput(LeanSphincsOneLeafKey.TOP_COUNTER);
        uint256[3] memory lengths =
            [SIGNATURE_LENGTH - 1, SIGNATURE_LENGTH - NODE_LENGTH, SIGNATURE_LENGTH - TOP_HEIGHT * NODE_LENGTH];
        for (uint256 i; i < lengths.length; ++i) {
            assertAllThreeGive(Input(input.publicKey, input.message, truncated(input.sig, lengths[i])), false);
        }
    }

    function test_verify_allThreeRejectASignatureReachingTheOneLeafRootUnderTheRootWithItsLowestBitFlipped() public {
        Input memory input = oneLeafInput(
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED,
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_RANDOMIZER,
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_BOTTOM_COUNTER,
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_MIDDLE_COUNTER,
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_MIDDLE_ROOT,
            ONE_LEAF_ROOT_LOWEST_BIT_FLIPPED_TOP_COUNTER
        );
        assertEq(specRoot(input), LeanSphincsOneLeafKey.ROOT);
        assertAllThreeGive(input, false);
    }

    function test_verify_allThreeRejectASignatureReachingTheOneLeafRootUnderTheRootWithItsHighestBitFlipped() public {
        Input memory input = oneLeafInput(
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED,
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_RANDOMIZER,
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_BOTTOM_COUNTER,
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_MIDDLE_COUNTER,
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_MIDDLE_ROOT,
            ONE_LEAF_ROOT_HIGHEST_BIT_FLIPPED_TOP_COUNTER
        );
        assertEq(specRoot(input), LeanSphincsOneLeafKey.ROOT);
        assertAllThreeGive(input, false);
    }

    function test_verify_bothAcceptTheKnownAnswerBehindANonCanonicalSignatureOffset() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory data = bytes.concat(
            ILeanSphincsVerifier.verify.selector,
            abi.encode(bytes32(answer.publicKey), bytes32(answer.message), NON_CANONICAL_SIGNATURE_OFFSET),
            bytes32(type(uint256).max),
            abi.encode(SIGNATURE_LENGTH),
            answer.signature,
            new bytes(32 - SIGNATURE_LENGTH % 32)
        );
        assertTrue(verdictOf(address(verifier), data));
        assertTrue(verdictOf(address(spec), data));
    }

    function testFuzz_verify_agreesWithTheSignerOnItsSignaturesAndTheirMutations(
        bytes32 seed,
        bytes32 message,
        bytes32 entropy
    ) public skippedUnderCoverage {
        Input memory signed = Input(signerPublicKey(seed), message, signerSignature(seed, message));
        assertAllThreeGive(signed, true);
        for (uint256 i; i < MUTATIONS_PER_SIGNATURE; ++i) {
            Input memory input = mutated(signed, i % MUTATION_KINDS, keccak256(abi.encode(entropy, i)));
            assertBothGive(input, signerAccepts(input));
        }
    }

    function testFuzz_verify_agreesWithTheSpecOnRandomSignatures(bytes32 publicKey, bytes32 message, bytes32 entropy)
        public
        skippedUnderCoverage
    {
        for (uint256 i; i < RANDOM_SIGNATURES_PER_RUN; ++i) {
            bytes memory sig = randomBytes(keccak256(abi.encode(entropy, i)), SIGNATURE_LENGTH);
            bool accepted = verifies(publicKey, message, sig);
            assertEq(spec.verify(publicKey, message, sig), accepted);
            assertFalse(accepted);
        }
    }

    function testFuzz_verify_agreesWithTheSpecOnArbitraryInputs(bytes32 publicKey, bytes32 message, bytes calldata sig)
        public
        view
    {
        bool accepted = verifies(publicKey, message, sig);
        assertEq(spec.verify(publicKey, message, sig), accepted);
        assertFalse(accepted);
    }

    function test_verify_signerSignatureGasIsWithinTheAdmissibleSignatureCeiling() public skippedUnderCoverage {
        uint256[] memory gasUsed = new uint256[](GAS_SAMPLES);
        for (uint256 i; i < GAS_SAMPLES; ++i) {
            gasUsed[i] = this.signerSignatureGas(i);
        }
        assertLe(logGasRange("signer signature verify gas", gasUsed), ADMISSIBLE_SIGNATURE_GAS_CEILING);
    }

    function test_verify_randomSignatureGasIsWithinTheEarlyRejectCeiling() public skippedUnderCoverage {
        uint256[] memory gasUsed = new uint256[](GAS_SAMPLES);
        for (uint256 i; i < GAS_SAMPLES; ++i) {
            gasUsed[i] = this.randomSignatureGas(i);
        }
        assertLe(logGasRange("random signature verify gas", gasUsed), EARLY_REJECT_GAS_CEILING);
    }

    /// @notice The verifier's gas on the signer's signature for sample, which it must accept.
    function signerSignatureGas(uint256 sample) external returns (uint256) {
        bytes32 seed = keccak256(abi.encode("seed", sample));
        bytes32 message = keccak256(abi.encode("message", sample));
        assertTrue(verifier.verify(signerPublicKey(seed), message, signerSignature(seed, message)));
        return vm.lastFrameGas().gasTotalUsed;
    }

    /// @notice The verifier's gas on the random signature, key and message for sample, which it must reject.
    function randomSignatureGas(uint256 sample) external view returns (uint256) {
        bytes32 entropy = keccak256(abi.encode("random signature", sample));
        bytes memory sig = randomBytes(entropy, SIGNATURE_LENGTH);
        assertFalse(verifier.verify(bytes32(draw(entropy, 0)), bytes32(draw(entropy, 1)), sig));
        return vm.lastFrameGas().gasTotalUsed;
    }

    function logGasRange(string memory label, uint256[] memory gasUsed) private returns (uint256 most) {
        uint256 least = type(uint256).max;
        uint256 total;
        for (uint256 i; i < gasUsed.length; ++i) {
            if (gasUsed[i] < least) least = gasUsed[i];
            if (gasUsed[i] > most) most = gasUsed[i];
            total += gasUsed[i];
        }
        emit log_named_uint(string.concat(label, ", min"), least);
        emit log_named_uint(string.concat(label, ", average"), total / gasUsed.length);
        emit log_named_uint(string.concat(label, ", max"), most);
    }

    function assertAllThreeGive(Input memory input, bool verdict) private {
        assertEq(signerAccepts(input), verdict);
        assertBothGive(input, verdict);
    }

    function assertBothGive(Input memory input, bool verdict) private view {
        assertEq(verifies(input.publicKey, input.message, input.sig), verdict);
        assertEq(spec.verify(input.publicKey, input.message, input.sig), verdict);
    }

    function signerAccepts(Input memory input) private returns (bool) {
        (bool rejected, bool accepted) =
            signerVerdict(abi.encodePacked(input.publicKey), abi.encodePacked(input.message), input.sig);
        assertEq(rejected, input.sig.length != SIGNATURE_LENGTH);
        return accepted;
    }

    function verifies(bytes32 publicKey, bytes32 message, bytes memory sig) private view returns (bool) {
        return verdictOf(address(verifier), abi.encodeCall(ILeanSphincsVerifier.verify, (publicKey, message, sig)));
    }

    function verdictOf(address implementation, bytes memory data) private view returns (bool) {
        (bool success, bytes memory result) = implementation.staticcall(data);
        assertTrue(success);
        assertEq(result.length, 32);
        return abi.decode(result, (bool));
    }

    function signerPublicKey(bytes32 seed) private returns (bytes32) {
        Vm.FfiResult memory result = signerKeyGen(abi.encodePacked(seed));
        assertEq(result.exitCode, 0);
        assertEq(result.stdout.length, PUBLIC_KEY_LENGTH);
        return bytes32(result.stdout);
    }

    function signerSignature(bytes32 seed, bytes32 message) private returns (bytes memory) {
        Vm.FfiResult memory result = signerSign(abi.encodePacked(seed), abi.encodePacked(message));
        assertEq(result.exitCode, 0);
        assertEq(result.stdout.length, SIGNATURE_LENGTH);
        return result.stdout;
    }

    function signerVerdict(bytes memory publicKey, bytes memory message, bytes memory sig)
        private
        returns (bool rejected, bool accepted)
    {
        string[] memory args = new string[](7);
        (args[0], args[1], args[2], args[3], args[4], args[5], args[6]) =
        (SIGNER, "--scheme", "n16", "verify", vm.toString(publicKey), vm.toString(message), vm.toString(sig));
        Vm.FfiResult memory result = vm.tryFfi(args);
        if (result.exitCode == SIGNER_REJECTS) return (true, false);
        assertEq(result.exitCode, 0);
        accepted = keccak256(result.stdout) == keccak256("true");
        assertTrue(accepted || keccak256(result.stdout) == keccak256("false"));
    }

    function signerKeyGen(bytes memory seed) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](5);
        (args[0], args[1], args[2], args[3], args[4]) = (SIGNER, "--scheme", "n16", "keygen", vm.toString(seed));
        return vm.tryFfi(args);
    }

    function signerSign(bytes memory seed, bytes memory message) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](6);
        (args[0], args[1], args[2], args[3], args[4], args[5]) =
            (SIGNER, "--scheme", "n16", "sign", vm.toString(seed), vm.toString(message));
        return vm.tryFfi(args);
    }

    function mutated(Input memory input, uint256 kind, bytes32 entropy) private pure returns (Input memory) {
        bytes memory sig = bytes.concat(input.sig);
        if (kind == 0) return Input(input.publicKey, input.message, xorBytes(sig, 1, entropy));
        if (kind == 1) {
            return Input(
                input.publicKey, input.message, xorBytes(sig, 2 + draw(entropy, 0) % (MAX_CHANGED_BYTES - 1), entropy)
            );
        }
        if (kind == 2) return Input(input.publicKey, input.message, overwriteRange(sig, entropy));
        if (kind == 3) return Input(input.publicKey, input.message, swapNodes(sig, entropy));
        if (kind == 4) return Input(input.publicKey, input.message, swapSections(sig, entropy));
        if (kind == 5) return Input(input.publicKey, input.message, resized(sig, entropy));
        if (draw(entropy, 0) % 2 == 0) return Input(input.publicKey, changed(input.message, entropy), sig);
        return Input(changed(input.publicKey, entropy), input.message, sig);
    }

    function xorBytes(bytes memory sig, uint256 count, bytes32 entropy) private pure returns (bytes memory) {
        for (uint256 j; j < count; ++j) {
            uint256 offset = draw(entropy, 2 * j + 1) % sig.length;
            sig[offset] ^= bytes1(uint8(1 + draw(entropy, 2 * j + 2) % 255));
        }
        return sig;
    }

    function overwriteRange(bytes memory sig, bytes32 entropy) private pure returns (bytes memory) {
        uint256 length = 1 + draw(entropy, 0) % MAX_OVERWRITTEN_BYTES;
        uint256 start = draw(entropy, 1) % (sig.length - length + 1);
        bytes memory replacement = randomBytes(entropy, length);
        for (uint256 j; j < length; ++j) {
            sig[start + j] = replacement[j];
        }
        return sig;
    }

    function swapNodes(bytes memory sig, bytes32 entropy) private pure returns (bytes memory) {
        uint256 a = draw(entropy, 0) % NODES;
        uint256 b = (a + 1 + draw(entropy, 1) % (NODES - 1)) % NODES;
        return swapRanges(sig, nodeOffset(a), nodeOffset(b), NODE_LENGTH);
    }

    function swapSections(bytes memory sig, bytes32 entropy) private pure returns (bytes memory) {
        uint256 variant = draw(entropy, 0) % SECTION_SWAPS;
        if (variant == 0) {
            uint256 a = draw(entropy, 1) % FORS_TREES;
            uint256 b = (a + 1 + draw(entropy, 2) % (FORS_TREES - 1)) % FORS_TREES;
            return swapRanges(
                sig, FORS_START + a * FORS_OPENING_LENGTH, FORS_START + b * FORS_OPENING_LENGTH, FORS_OPENING_LENGTH
            );
        }
        if (variant == 1) {
            uint256 a = draw(entropy, 1) % LAYERS;
            uint256 b = (a + 1 + draw(entropy, 2) % (LAYERS - 1)) % LAYERS;
            return swapRanges(sig, layerStart(a), layerStart(b), WOTS_SIGNATURE_LENGTH);
        }
        return swapRanges(sig, BOTTOM_LAYER_START, MIDDLE_LAYER_START, BOTTOM_LAYER_LENGTH);
    }

    function resized(bytes memory sig, bytes32 entropy) private pure returns (bytes memory) {
        if (draw(entropy, 0) % 2 == 0) {
            return bytes.concat(sig, randomBytes(entropy, 1 + draw(entropy, 1) % SIGNATURE_LENGTH));
        }
        return truncated(sig, draw(entropy, 1) % SIGNATURE_LENGTH);
    }

    function truncated(bytes memory sig, uint256 length) private pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 j; j < length; ++j) {
            out[j] = sig[j];
        }
    }

    function changed(bytes32 value, bytes32 entropy) private pure returns (bytes32) {
        uint256 variant = draw(entropy, 1) % VALUE_CHANGES;
        if (variant == 0) return value ^ bytes32(uint256(1) << (draw(entropy, 2) % 256));
        if (variant == 1) return value ^ bytes32(draw(entropy, 2));
        return (value << 128) | (value >> 128);
    }

    function swapRanges(bytes memory sig, uint256 a, uint256 b, uint256 length) private pure returns (bytes memory) {
        for (uint256 j; j < length; ++j) {
            (sig[a + j], sig[b + j]) = (sig[b + j], sig[a + j]);
        }
        return sig;
    }

    function nodeOffset(uint256 node) private pure returns (uint256) {
        if (node < RANDOMIZER_AND_FORS_NODES) return node * NODE_LENGTH;
        node -= RANDOMIZER_AND_FORS_NODES;
        if (node < CHAINS + BOTTOM_HEIGHT) return BOTTOM_LAYER_START + COUNTER_LENGTH + node * NODE_LENGTH;
        node -= CHAINS + BOTTOM_HEIGHT;
        if (node < CHAINS + MIDDLE_HEIGHT) return MIDDLE_LAYER_START + COUNTER_LENGTH + node * NODE_LENGTH;
        node -= CHAINS + MIDDLE_HEIGHT;
        return TOP_LAYER_START + COUNTER_LENGTH + node * NODE_LENGTH;
    }

    function layerStart(uint256 layer) private pure returns (uint256) {
        if (layer == 0) return BOTTOM_LAYER_START;
        if (layer == 1) return MIDDLE_LAYER_START;
        return TOP_LAYER_START;
    }

    function randomBytes(bytes32 entropy, uint256 length) private pure returns (bytes memory) {
        bytes32[] memory words = new bytes32[](length / 32);
        for (uint256 j; j < words.length; ++j) {
            words[j] = keccak256(abi.encode(entropy, "word", j));
        }
        bytes32 last = keccak256(abi.encode(entropy, "word", words.length));
        bytes memory tail = new bytes(length % 32);
        for (uint256 j; j < tail.length; ++j) {
            tail[j] = last[j];
        }
        return bytes.concat(abi.encodePacked(words), tail);
    }

    function draw(bytes32 entropy, uint256 index) private pure returns (uint256) {
        return uint256(keccak256(abi.encode(entropy, index)));
    }

    function specRoot(Input memory input) private view returns (bytes16 node) {
        bytes16 pkSeed = bytes16(input.publicKey);
        (uint64 idx, uint256[FORS_TREES] memory leaves) =
            spec.digestFields(spec.hMsg(bytes16(input.sig), pkSeed, bytes16(input.publicKey << 128), input.message));
        node = spec.forsRecover(pkSeed, idx, leaves, input.sig);
        for (uint256 layer; layer < LAYERS; ++layer) {
            LeanSphincsSpec.OtsKey memory key = spec.otsKeyOfIndex(layer, idx);
            (bool admissible, bytes16 leaf) = spec.wotsLeaf(pkSeed, key, node, input.sig);
            assertTrue(admissible);
            node = spec.treeFold(pkSeed, key, leaf, input.sig);
        }
    }

    function oneLeafInput(uint32 topCounter) private view returns (Input memory) {
        return Input(LeanSphincsOneLeafKey.publicKey(), bytes32(0), LeanSphincsOneLeafKey.signature(spec, topCounter));
    }

    function oneLeafInput(
        bytes16 root,
        bytes16 randomizer,
        uint32 bottomCounter,
        uint32 middleCounter,
        bytes16 middleRoot,
        uint32 topCounter
    ) private view returns (Input memory) {
        return Input(
            bytes32(uint256(uint128(root))),
            bytes32(0),
            LeanSphincsOneLeafKey.signature(spec, randomizer, bottomCounter, middleCounter, middleRoot, topCounter)
        );
    }
}
