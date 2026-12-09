// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test, Vm} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ILeanSphincsVerifier} from "../src/verifier/ILeanSphincsVerifier.sol";
import {LeanSphincsVerifier} from "../src/verifier/LeanSphincsVerifier.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks LeanSphincsVerifier input for input against the executable specification and the leanVM signer's CLI.
contract LeanSphincsDiffTest is Test, LeanSphincsFixtures {
    struct Input {
        bytes publicKey;
        bytes message;
        bytes sig;
    }

    string private constant SIGNER = "cache/cargo/release/lean-sphincs-signer";
    int32 private constant SIGNER_REJECTS = 2;
    uint256 private constant PUBLIC_KEY_LENGTH = 36;
    uint256 private constant MESSAGE_LENGTH = 36;
    uint256 private constant SIGNATURE_LENGTH = 9930;
    uint256 private constant NON_CANONICAL_SIGNATURE_OFFSET = 0x140;
    uint256 private constant NODE_LENGTH = 18;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 72;
    uint256 private constant LAYERS = 3;
    uint256 private constant FORS_START = 18;
    uint256 private constant FORS_TREES = 28;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant FORS_OPENING_LENGTH = (1 + FORS_HEIGHT) * NODE_LENGTH;
    uint256 private constant BOTTOM_LAYER_START = 5562;
    uint256 private constant MIDDLE_LAYER_START = 7006;
    uint256 private constant TOP_LAYER_START = 8450;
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
    uint256 private constant ADMISSIBLE_SIGNATURE_GAS_CEILING = 93_500;
    uint256 private constant EARLY_REJECT_GAS_CEILING = 50_500;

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
        assertAllThreeGive(Input(answer.publicKey, answer.message, answer.signature), true);
    }

    function test_verify_allThreeRejectEveryRejectCase() public {
        vm.pauseGasMetering();
        RejectCase[] memory cases = rejectCases();
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertAllThreeGive(Input(c.publicKey, c.message, c.signature), false);
        }
    }

    function test_verify_allThreeRejectTheKnownAnswerWithoutItsLastBytes() public {
        KnownAnswer memory answer = knownAnswer();
        uint256[3] memory cut = [uint256(1), NODE_LENGTH, TOP_HEIGHT * NODE_LENGTH];
        for (uint256 i; i < cut.length; ++i) {
            assertAllThreeGive(Input(answer.publicKey, answer.message, withoutLast(answer.signature, cut[i])), false);
        }
    }

    function test_verify_bothAcceptTheKnownAnswerBehindANonCanonicalSignatureOffset() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory head = bytes.concat(
            ILeanSphincsVerifier.verify.selector,
            abi.encode(uint256(0x60), uint256(0xc0), NON_CANONICAL_SIGNATURE_OFFSET),
            abi.encode(PUBLIC_KEY_LENGTH),
            answer.publicKey,
            new bytes(64 - PUBLIC_KEY_LENGTH)
        );
        bytes memory data = bytes.concat(
            head,
            abi.encode(MESSAGE_LENGTH),
            answer.message,
            new bytes(64 - MESSAGE_LENGTH),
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
        bytes4 messageLow,
        bytes32 entropy
    ) public skippedUnderCoverage {
        bytes memory message = bytes.concat(messageHigh, messageLow);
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
            Input memory input = Input(
                bytes.concat(publicKey, bytes4(entropy)),
                bytes.concat(message, bytes4(publicKey)),
                randomBytes(keccak256(abi.encode(entropy, i)), SIGNATURE_LENGTH)
            );
            bool accepted = verifies(input);
            assertEq(spec.verify(input.publicKey, input.message, input.sig), accepted);
            assertFalse(accepted);
        }
    }

    function testFuzz_verify_agreesWithTheSpecOnArbitraryInputs(
        bytes calldata publicKey,
        bytes calldata message,
        bytes calldata sig
    ) public view {
        bool accepted = verifies(Input(publicKey, message, sig));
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
        bytes memory message = bytes.concat(keccak256(abi.encode("message", sample)), bytes4(seed));
        assertTrue(verifier.verify(signerPublicKey(seed), message, signerSignature(seed, message)));
        return vm.lastFrameGas().gasTotalUsed;
    }

    /// @notice The verifier's gas on the random signature, key and message for sample, which it must reject.
    function randomSignatureGas(uint256 sample) external view returns (uint256) {
        bytes32 entropy = keccak256(abi.encode("random signature", sample));
        bytes memory sig = randomBytes(entropy, SIGNATURE_LENGTH);
        bytes memory publicKey = randomBytes(keccak256(abi.encode(entropy, "publicKey")), PUBLIC_KEY_LENGTH);
        bytes memory message = randomBytes(keccak256(abi.encode(entropy, "message")), MESSAGE_LENGTH);
        assertFalse(verifier.verify(publicKey, message, sig));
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
        assertEq(verifies(input), verdict);
        assertEq(spec.verify(input.publicKey, input.message, input.sig), verdict);
    }

    function signerAccepts(Input memory input) private returns (bool) {
        (bool rejected, bool accepted) = signerVerdict(input.publicKey, input.message, input.sig);
        assertEq(
            rejected,
            input.publicKey.length != PUBLIC_KEY_LENGTH || input.message.length != MESSAGE_LENGTH
                || input.sig.length != SIGNATURE_LENGTH
        );
        return accepted;
    }

    function verifies(Input memory input) private view returns (bool) {
        return verdictOf(
            address(verifier), abi.encodeCall(ILeanSphincsVerifier.verify, (input.publicKey, input.message, input.sig))
        );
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
        (args[0], args[1], args[2], args[3]) = (SIGNER, "--scheme", "n18", "verify");
        (args[4], args[5], args[6]) = (vm.toString(publicKey), vm.toString(message), vm.toString(sig));
        Vm.FfiResult memory result = vm.tryFfi(args);
        if (result.exitCode == SIGNER_REJECTS) return (true, false);
        assertEq(result.exitCode, 0);
        accepted = keccak256(result.stdout) == keccak256("true");
        assertTrue(accepted || keccak256(result.stdout) == keccak256("false"));
    }

    function signerKeyGen(bytes memory seed) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](5);
        (args[0], args[1], args[2], args[3], args[4]) = (SIGNER, "--scheme", "n18", "keygen", vm.toString(seed));
        return vm.tryFfi(args);
    }

    function signerSign(bytes memory seed, bytes memory message) private returns (Vm.FfiResult memory) {
        string[] memory args = new string[](6);
        (args[0], args[1], args[2], args[3]) = (SIGNER, "--scheme", "n18", "sign");
        (args[4], args[5]) = (vm.toString(seed), vm.toString(message));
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
