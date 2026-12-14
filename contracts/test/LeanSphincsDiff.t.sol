// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test, Vm} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";
import {ILeanSphincsVerifier} from "../src/verifier/ILeanSphincsVerifier.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks Safu's verifier (ethereum/lean-sphincs' LeanSphincs) input for input against the executable specification
/// and the leanVM signer's CLI.
contract LeanSphincsDiffTest is Test, LeanSphincsFixtures {
    /// The verifier's inputs: PK.seed in P, PK.root in root, the message in m0 and m1, each at the start of its word.
    struct Input {
        bytes32 P;
        bytes32 root;
        bytes32 m0;
        bytes32 m1;
        bytes sig;
    }

    string private constant SIGNER = "cache/cargo/release/lean-sphincs-signer";
    int32 private constant SIGNER_REJECTS = 2;
    uint256 private constant PUBLIC_KEY_LENGTH = 40;
    uint256 private constant MESSAGE_LENGTH = 40;
    uint256 private constant SIGNATURE_LENGTH = 6772;
    uint256 private constant NON_CANONICAL_SIGNATURE_OFFSET = 0xc0;
    uint256 private constant NODE_LENGTH = 20;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 40;
    uint256 private constant LAYERS = 3;
    uint256 private constant FORS_START = 20;
    uint256 private constant FORS_TREES = 17;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant FORS_OPENING_LENGTH = (1 + FORS_HEIGHT) * NODE_LENGTH;
    uint256 private constant BOTTOM_LAYER_START = 3760;
    uint256 private constant MIDDLE_LAYER_START = 4664;
    uint256 private constant TOP_LAYER_START = 5568;
    uint256 private constant BOTTOM_HEIGHT = 5;
    uint256 private constant MIDDLE_HEIGHT = 5;
    uint256 private constant TOP_HEIGHT = 20;
    uint256 private constant WOTS_SIGNATURE_LENGTH = COUNTER_LENGTH + CHAINS * NODE_LENGTH;
    uint256 private constant BOTTOM_LAYER_LENGTH = WOTS_SIGNATURE_LENGTH + BOTTOM_HEIGHT * NODE_LENGTH;
    uint256 private constant RANDOMIZER_AND_FORS_NODES = 1 + FORS_TREES * (1 + FORS_HEIGHT);
    uint256 private constant NODES =
        RANDOMIZER_AND_FORS_NODES + LAYERS * CHAINS + BOTTOM_HEIGHT + MIDDLE_HEIGHT + TOP_HEIGHT;
    uint256 private constant MUTATION_KINDS = 8;
    uint256 private constant MUTATIONS_PER_SIGNATURE = 2 * MUTATION_KINDS;
    uint256 private constant MAX_CHANGED_BYTES = 16;
    uint256 private constant MAX_OVERWRITTEN_BYTES = 256;
    uint256 private constant SECTION_SWAPS = 3;
    uint256 private constant VALUE_CHANGES = 3;
    /// The bytes of P, root and m1 the verifier reads; the rest of each word must be zero.
    uint256 private constant MESSAGE_TAIL_LENGTH = MESSAGE_LENGTH - 32;
    uint256 private constant RANDOM_SIGNATURES_PER_RUN = 16;
    uint256 private constant GAS_SAMPLES = 128;
    uint256 private constant ADMISSIBLE_SIGNATURE_GAS_CEILING = 109_000;
    uint256 private constant EARLY_REJECT_GAS_CEILING = 54_500;

    ILeanSphincsVerifier private verifier;
    LeanSphincsSpec private spec;

    modifier skippedUnderCoverage() {
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage), "coverage builds without the optimizer");
        _;
    }

    function setUp() public {
        verifier = ILeanSphincsVerifier(address(new LeanSphincs()));
        spec = new LeanSphincsSpec();
    }

    function test_signer_reproducesTheKnownAnswer() public {
        KnownAnswer memory answer = knownAnswer();
        Vm.FfiResult memory result = signerKeyGen(answer.seed);
        assertEq(result.exitCode, 0);
        assertEq(result.stdout, answer.publicKey);
        result = signerSign(answer.seed, answer.message);
        assertEq(result.exitCode, 0);
        assertEq(result.stdout, answer.signature);
    }

    function test_signer_rejectsInputsOfTheWrongLength() public {
        KnownAnswer memory answer = knownAnswer();
        assertEq(signerKeyGen(withoutLast(answer.seed, 1)).exitCode, SIGNER_REJECTS);
        assertEq(signerSign(answer.seed, withoutLast(answer.message, 4)).exitCode, SIGNER_REJECTS);
        (bool rejected,) = signerVerdict(withoutLast(answer.publicKey, 4), answer.message, answer.signature);
        assertTrue(rejected);
        (rejected,) = signerVerdict(answer.publicKey, answer.message, withoutLast(answer.signature, 1));
        assertTrue(rejected);
    }

    function test_verify_allThreeAcceptTheKnownAnswer() public {
        KnownAnswer memory answer = knownAnswer();
        assertAllThreeGive(input(answer.publicKey, answer.message, answer.signature), true);
    }

    function test_verify_allThreeRejectEveryRejectCase() public {
        vm.pauseGasMetering();
        RejectCase[] memory cases = rejectCases();
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertAllThreeGive(input(c.publicKey, c.message, c.signature), false);
        }
    }

    function test_verify_allThreeRejectTheKnownAnswerWithoutItsLastBytes() public {
        KnownAnswer memory answer = knownAnswer();
        uint256[3] memory cut = [uint256(1), NODE_LENGTH, TOP_HEIGHT * NODE_LENGTH];
        for (uint256 i; i < cut.length; ++i) {
            assertAllThreeGive(input(answer.publicKey, answer.message, withoutLast(answer.signature, cut[i])), false);
        }
    }

    function test_verify_bothAcceptTheKnownAnswerBehindANonCanonicalSignatureOffset() public view {
        KnownAnswer memory answer = knownAnswer();
        Input memory known = input(answer.publicKey, answer.message, answer.signature);
        bytes memory data = bytes.concat(
            ILeanSphincsVerifier.verify.selector,
            abi.encode(known.P, known.root, known.m0, known.m1, NON_CANONICAL_SIGNATURE_OFFSET),
            bytes32(type(uint256).max),
            abi.encode(SIGNATURE_LENGTH)
        );
        data = bytes.concat(data, answer.signature, new bytes(32 - SIGNATURE_LENGTH % 32));
        assertTrue(verdictOf(address(verifier), data));
        assertTrue(verdictOf(address(spec), data));
    }

    function testFuzz_verify_agreesWithTheSignerOnItsSignaturesAndTheirMutations(
        bytes32 seed,
        bytes32 messageHigh,
        bytes8 messageLow,
        bytes32 entropy
    ) public skippedUnderCoverage {
        bytes memory message = bytes.concat(messageHigh, messageLow);
        Input memory signed = input(signerPublicKey(seed), message, signerSignature(seed, message));
        assertAllThreeGive(signed, true);
        for (uint256 i; i < MUTATIONS_PER_SIGNATURE; ++i) {
            Input memory changedInput = mutated(signed, i % MUTATION_KINDS, keccak256(abi.encode(entropy, i)));
            assertBothGive(changedInput, signerAccepts(changedInput) && canonical(changedInput));
        }
    }

    function testFuzz_verify_agreesWithTheSpecOnRandomSignatures(bytes32 publicKey, bytes32 message, bytes32 entropy)
        public
        skippedUnderCoverage
    {
        for (uint256 i; i < RANDOM_SIGNATURES_PER_RUN; ++i) {
            Input memory random = input(
                bytes.concat(publicKey, bytes8(entropy)),
                bytes.concat(message, bytes8(publicKey)),
                randomBytes(keccak256(abi.encode(entropy, i)), SIGNATURE_LENGTH)
            );
            bool accepted = verifies(random);
            assertEq(specVerifies(random), accepted);
            assertFalse(accepted);
        }
    }

    function testFuzz_verify_agreesWithTheSpecOnArbitraryInputs(
        bytes32 P,
        bytes32 root,
        bytes32 m0,
        bytes32 m1,
        bytes calldata sig
    ) public view {
        Input memory arbitrary = Input(P, root, m0, m1, sig);
        bool accepted = verifies(arbitrary);
        assertEq(specVerifies(arbitrary), accepted);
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
        bytes memory message = bytes.concat(keccak256(abi.encode("message", sample)), bytes8(seed));
        Input memory signed = input(signerPublicKey(seed), message, signerSignature(seed, message));
        assertTrue(verifier.verify(signed.P, signed.root, signed.m0, signed.m1, signed.sig));
        return vm.lastFrameGas().gasTotalUsed;
    }

    /// @notice The verifier's gas on the random signature, key and message for sample, which it must reject.
    function randomSignatureGas(uint256 sample) external view returns (uint256) {
        bytes32 entropy = keccak256(abi.encode("random signature", sample));
        bytes memory sig = randomBytes(entropy, SIGNATURE_LENGTH);
        bytes memory publicKey = randomBytes(keccak256(abi.encode(entropy, "publicKey")), PUBLIC_KEY_LENGTH);
        bytes memory message = randomBytes(keccak256(abi.encode(entropy, "message")), MESSAGE_LENGTH);
        Input memory random = input(publicKey, message, sig);
        assertFalse(verifier.verify(random.P, random.root, random.m0, random.m1, random.sig));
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

    function assertAllThreeGive(Input memory given, bool verdict) private {
        assertEq(signerAccepts(given), verdict);
        assertBothGive(given, verdict);
    }

    function assertBothGive(Input memory given, bool verdict) private view {
        assertEq(verifies(given), verdict);
        assertEq(specVerifies(given), verdict);
    }

    /// The signer's verdict on the 40-byte public key and message the input's words begin with; it never sees the
    /// rest of the words, which `canonical` checks.
    function signerAccepts(Input memory given) private returns (bool) {
        (bool rejected, bool accepted) = signerVerdict(publicKeyOf(given), messageOf(given), given.sig);
        assertEq(rejected, given.sig.length != SIGNATURE_LENGTH);
        return accepted;
    }

    function verifies(Input memory given) private view returns (bool) {
        return verdictOf(address(verifier), calldataOf(given));
    }

    function specVerifies(Input memory given) private view returns (bool) {
        return verdictOf(address(spec), calldataOf(given));
    }

    function calldataOf(Input memory given) private pure returns (bytes memory) {
        return abi.encodeCall(ILeanSphincsVerifier.verify, (given.P, given.root, given.m0, given.m1, given.sig));
    }

    /// The input of a 40-byte public key PK.seed ‖ PK.root and a 40-byte message.
    function input(bytes memory publicKey, bytes memory message, bytes memory sig) private pure returns (Input memory) {
        return Input(
            word(publicKey, 0, NODE_LENGTH),
            word(publicKey, NODE_LENGTH, NODE_LENGTH),
            word(message, 0, 32),
            word(message, 32, MESSAGE_TAIL_LENGTH),
            sig
        );
    }

    function publicKeyOf(Input memory given) private pure returns (bytes memory) {
        return bytes.concat(bytes20(given.P), bytes20(given.root));
    }

    function messageOf(Input memory given) private pure returns (bytes memory) {
        return bytes.concat(given.m0, bytes8(given.m1));
    }

    /// Whether every byte after P's and root's 20 and m1's 8 is zero.
    function canonical(Input memory given) private pure returns (bool) {
        return uint256(given.P) << (8 * NODE_LENGTH) == 0 && uint256(given.root) << (8 * NODE_LENGTH) == 0
            && uint256(given.m1) << (8 * MESSAGE_TAIL_LENGTH) == 0;
    }

    function verdictOf(address implementation, bytes memory data) private view returns (bool) {
        (bool success, bytes memory result) = implementation.staticcall(data);
        assertTrue(success);
        assertEq(result.length, 32);
        return abi.decode(result, (bool));
    }

    function signerPublicKey(bytes32 seed) private returns (bytes memory) {
        Vm.FfiResult memory result = signerKeyGen(abi.encodePacked(seed));
        assertEq(result.exitCode, 0);
        assertEq(result.stdout.length, PUBLIC_KEY_LENGTH);
        return result.stdout;
    }

    function signerSignature(bytes32 seed, bytes memory message) private returns (bytes memory) {
        Vm.FfiResult memory result = signerSign(abi.encodePacked(seed), message);
        assertEq(result.exitCode, 0);
        assertEq(result.stdout.length, SIGNATURE_LENGTH);
        return result.stdout;
    }

    function signerVerdict(bytes memory publicKey, bytes memory message, bytes memory sig)
        private
        returns (bool rejected, bool accepted)
    {
        string[] memory args = new string[](7);
        (args[0], args[1], args[2], args[3]) = (SIGNER, "--scheme", "n20", "verify");
        (args[4], args[5], args[6]) = (vm.toString(publicKey), vm.toString(message), vm.toString(sig));
        Vm.FfiResult memory result = vm.tryFfi(args);
        if (result.exitCode == SIGNER_REJECTS) return (true, false);
        assertEq(result.exitCode, 0);
        accepted = keccak256(result.stdout) == keccak256("true");
        assertTrue(accepted || keccak256(result.stdout) == keccak256("false"));
    }

    function signerKeyGen(bytes memory seed) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](5);
        (args[0], args[1], args[2], args[3], args[4]) = (SIGNER, "--scheme", "n20", "keygen", vm.toString(seed));
        return vm.tryFfi(args);
    }

    function signerSign(bytes memory seed, bytes memory message) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](6);
        (args[0], args[1], args[2], args[3]) = (SIGNER, "--scheme", "n20", "sign");
        (args[4], args[5]) = (vm.toString(seed), vm.toString(message));
        return vm.tryFfi(args);
    }

    function mutated(Input memory given, uint256 kind, bytes32 entropy) private pure returns (Input memory out) {
        out = Input(given.P, given.root, given.m0, given.m1, bytes.concat(given.sig));
        if (kind == 0) {
            out.sig = xorBytes(out.sig, 1, entropy);
        } else if (kind == 1) {
            out.sig = xorBytes(out.sig, 2 + draw(entropy, 0) % (MAX_CHANGED_BYTES - 1), entropy);
        } else if (kind == 2) {
            out.sig = overwriteRange(out.sig, entropy);
        } else if (kind == 3) {
            out.sig = swapNodes(out.sig, entropy);
        } else if (kind == 4) {
            out.sig = swapSections(out.sig, entropy);
        } else if (kind == 5) {
            out.sig = resized(out.sig, entropy);
        } else if (kind == 6) {
            if (draw(entropy, 0) % 2 == 0) {
                bytes memory message = changed(messageOf(given), entropy);
                (out.m0, out.m1) = (word(message, 0, 32), word(message, 32, MESSAGE_TAIL_LENGTH));
            } else {
                bytes memory publicKey = changed(publicKeyOf(given), entropy);
                (out.P, out.root) = (word(publicKey, 0, NODE_LENGTH), word(publicKey, NODE_LENGTH, NODE_LENGTH));
            }
        } else {
            // A nonzero bit after the 20 bytes of P or root, or after m1's 8.
            uint256 which = draw(entropy, 0) % 3;
            uint256 used = which == 2 ? MESSAGE_TAIL_LENGTH : NODE_LENGTH;
            bytes32 bit = bytes32(uint256(1) << (draw(entropy, 1) % (8 * (32 - used))));
            if (which == 0) out.P |= bit;
            else if (which == 1) out.root |= bit;
            else out.m1 |= bit;
        }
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

    function changed(bytes memory value, bytes32 entropy) private pure returns (bytes memory out) {
        out = bytes.concat(value);
        uint256 variant = draw(entropy, 1) % VALUE_CHANGES;
        if (variant == 0) {
            uint256 bit = draw(entropy, 2) % (8 * out.length);
            out[bit / 8] ^= bytes1(uint8(1 << (bit % 8)));
        } else if (variant == 1) {
            bytes memory mask = randomBytes(entropy, out.length);
            for (uint256 j; j < out.length; ++j) {
                out[j] ^= mask[j] == 0 ? bytes1(0x01) : mask[j];
            }
        } else {
            uint256 half = out.length / 2;
            for (uint256 j; j < half; ++j) {
                (out[j], out[half + j]) = (out[half + j], out[j]);
            }
            if (keccak256(out) == keccak256(value)) out[0] ^= 0x01;
        }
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

    function withoutLast(bytes memory data, uint256 cut) private pure returns (bytes memory) {
        return truncated(data, data.length - cut);
    }
}
