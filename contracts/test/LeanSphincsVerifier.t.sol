// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";
import {ILeanSphincsVerifier} from "../src/verifier/ILeanSphincsVerifier.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";

/// Checks Safu's verifier, ethereum/lean-sphincs' LeanSphincs built with this repository's settings, against Safu's n20
/// vectors, changed inputs, nonzero padding, wrong lengths and its gas. Upstream's own tests are lean-sphincs/test/.
contract LeanSphincsVerifierTest is Test, LeanSphincsFixtures {
    uint256 private constant PUBLIC_KEY_LENGTH = 40;
    uint256 private constant MESSAGE_LENGTH = 40;
    uint256 private constant SIGNATURE_LENGTH = 6772;
    uint256 private constant REJECT_CASES = 21;
    /// Selector, P, root, m0, m1 and the signature's offset, then its length word.
    uint256 private constant CALLDATA_SIGNATURE_START = 4 + 5 * 32 + 32;
    uint256 private constant NODE_LENGTH = 20;
    uint256 private constant FORS_START = 20;
    uint256 private constant FORS_TREES = 17;
    uint256 private constant FORS_TREE_LENGTH = 220;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant BOTTOM_LAYER_START = 3760;
    uint256 private constant MIDDLE_LAYER_START = 4664;
    uint256 private constant TOP_LAYER_START = 5568;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 40;
    uint256 private constant PATH_START = COUNTER_LENGTH + CHAINS * NODE_LENGTH;
    uint256 private constant BOTTOM_HEIGHT = 5;
    uint256 private constant MIDDLE_HEIGHT = 5;
    uint256 private constant TOP_HEIGHT = 20;
    uint256 private constant KNOWN_ANSWER_GAS_CEILING = 108_500;
    uint256 private constant INADMISSIBLE_BOTTOM_COUNTER_GAS_CEILING = 54_500;
    uint256 private constant WRONG_LENGTH_GAS_CEILING = 1_000;

    ILeanSphincsVerifier private verifier;

    modifier skippedUnderCoverage() {
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage), "coverage builds without the optimizer");
        _;
    }

    function setUp() public {
        verifier = ILeanSphincsVerifier(address(new LeanSphincs()));
    }

    function test_verify_acceptsTheKnownAnswer() public view {
        KnownAnswer memory answer = knownAnswer();
        assertTrue(verifies(answer.publicKey, answer.message, answer.signature));
    }

    function test_verify_rejectsEveryRejectCase() public view {
        RejectCase[] memory cases = rejectCases();
        assertEq(cases.length, REJECT_CASES);
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertFalse(verifies(c.publicKey, c.message, c.signature), c.name);
        }
    }

    function test_verify_rejectsAChangeToAnyRandomizerByte() public view {
        assertRejectsChangesAt(everyByte(0, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryForsSecret() public view {
        assertRejectsChangesAt(sectionEnds(FORS_START, FORS_TREES, FORS_TREE_LENGTH));
    }

    function test_verify_rejectsAChangeToTheFirstByteOfEveryForsPathNode() public view {
        assertRejectsChangesAt(forsPathNodeBytes(0));
    }

    function test_verify_rejectsAChangeToTheLastByteOfEveryForsPathNode() public view {
        assertRejectsChangesAt(forsPathNodeBytes(NODE_LENGTH - 1));
    }

    function test_verify_rejectsAChangeToAnyBottomCounterByte() public view {
        assertRejectsChangesAt(everyByte(BOTTOM_LAYER_START, COUNTER_LENGTH));
    }

    function test_verify_rejectsAChangeToAnyMiddleCounterByte() public view {
        assertRejectsChangesAt(everyByte(MIDDLE_LAYER_START, COUNTER_LENGTH));
    }

    function test_verify_rejectsAChangeToAnyTopCounterByte() public view {
        assertRejectsChangesAt(everyByte(TOP_LAYER_START, COUNTER_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryBottomChainValue() public view {
        assertRejectsChangesAt(sectionEnds(BOTTOM_LAYER_START + COUNTER_LENGTH, CHAINS, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryMiddleChainValue() public view {
        assertRejectsChangesAt(sectionEnds(MIDDLE_LAYER_START + COUNTER_LENGTH, CHAINS, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryTopChainValue() public view {
        assertRejectsChangesAt(sectionEnds(TOP_LAYER_START + COUNTER_LENGTH, CHAINS, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryBottomPathNode() public view {
        assertRejectsChangesAt(sectionEnds(BOTTOM_LAYER_START + PATH_START, BOTTOM_HEIGHT, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeAtTheEndsOfEveryMiddlePathNode() public view {
        assertRejectsChangesAt(sectionEnds(MIDDLE_LAYER_START + PATH_START, MIDDLE_HEIGHT, NODE_LENGTH));
    }

    /// The top path: the kept subtree's 10 nodes, then the 10 surrogates.
    function test_verify_rejectsAChangeAtTheEndsOfEveryTopPathNode() public view {
        assertRejectsChangesAt(sectionEnds(TOP_LAYER_START + PATH_START, TOP_HEIGHT, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeToTheLastByte() public view {
        assertRejectsChangesAt(everyByte(SIGNATURE_LENGTH - 1, 1));
    }

    function test_verify_rejectsAChangeToAnyPublicKeySeedByte() public view {
        KnownAnswer memory answer = knownAnswer();
        for (uint256 i; i < NODE_LENGTH; ++i) {
            bytes memory publicKey = bytes.concat(answer.publicKey);
            publicKey[i] ^= 0x01;
            assertFalse(verifies(publicKey, answer.message, answer.signature), vm.toString(i));
        }
    }

    function test_verify_rejectsAChangeToAnyPublicKeyRootBit() public view {
        KnownAnswer memory answer = knownAnswer();
        for (uint256 i = NODE_LENGTH * 8; i < PUBLIC_KEY_LENGTH * 8; ++i) {
            bytes memory publicKey = bytes.concat(answer.publicKey);
            publicKey[i / 8] ^= bytes1(uint8(1 << (i % 8)));
            assertFalse(verifies(publicKey, answer.message, answer.signature), vm.toString(i));
        }
    }

    function test_verify_rejectsAChangeToAnyMessageByte() public view {
        KnownAnswer memory answer = knownAnswer();
        for (uint256 i; i < MESSAGE_LENGTH; ++i) {
            bytes memory message = bytes.concat(answer.message);
            message[i] ^= 0x01;
            assertFalse(verifies(answer.publicKey, message, answer.signature), vm.toString(i));
        }
    }

    function test_verify_rejectsThePublicKeyWithItsHalvesSwapped() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory swapped = bytes.concat(bytes20(slice(answer.publicKey, NODE_LENGTH)), bytes20(answer.publicKey));
        assertFalse(verifies(swapped, answer.message, answer.signature));
    }

    /// SafuOwner signs bytes8(0) ‖ keccak256(...): neither a hash alone nor the message moved by those 8 bytes verifies.
    function test_verify_rejectsTheKnownAnswerUnderItsMessageShiftedOrHashed() public view {
        KnownAnswer memory answer = knownAnswer();
        assertFalse(verifies(answer.publicKey, bytes.concat(bytes8(0), bytes32(answer.message)), answer.signature));
        assertFalse(verifies(answer.publicKey, bytes.concat(bytes32(answer.message), bytes8(0)), answer.signature));
        assertFalse(verifies(answer.publicKey, bytes.concat(bytes8(0), keccak256(answer.message)), answer.signature));
    }

    /// P and root are 20 bytes and m1 8 bytes at the start of their words: a nonzero byte after any of them rejects.
    function test_verify_rejectsANonzeroByteAfterTheKeyHalvesOrTheMessage() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory data = verifyCalldata(answer.publicKey, answer.message, answer.signature);
        assertTrue(verdictOf(data));
        uint256[3] memory words = [uint256(0), 1, 3];
        uint256[3] memory used = [NODE_LENGTH, NODE_LENGTH, MESSAGE_LENGTH - 32];
        for (uint256 w; w < words.length; ++w) {
            for (uint256 i = used[w]; i < 32; ++i) {
                uint256 offset = 4 + 32 * words[w] + i;
                data[offset] = 0x01;
                assertFalse(verdictOf(data), string.concat(vm.toString(words[w]), ":", vm.toString(i)));
                data[offset] = 0x00;
            }
        }
        assertTrue(verdictOf(data));
    }

    function test_verify_returnsFalseForWrongSignatureLengths() public view {
        KnownAnswer memory answer = knownAnswer();
        uint256[7] memory lengths = [uint256(0), 1, 7740, 9930, SIGNATURE_LENGTH - 1, SIGNATURE_LENGTH + 1, 20_000];
        for (uint256 i; i < lengths.length; ++i) {
            bytes memory sig = resized(answer.signature, lengths[i]);
            assertFalse(verifies(answer.publicKey, answer.message, sig), vm.toString(lengths[i]));
        }
    }

    function test_verify_ignoresCalldataAfterTheSignature() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory data = bytes.concat(
            verifyCalldata(answer.publicKey, answer.message, answer.signature), bytes32(type(uint256).max)
        );
        for (uint256 i = CALLDATA_SIGNATURE_START + SIGNATURE_LENGTH; i < data.length; ++i) {
            data[i] = 0xff;
        }
        assertTrue(verdictOf(data));
    }

    function test_verify_knownAnswerGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        uint256 gasUsed = verifyGas(answer.publicKey, answer.message, answer.signature, true);
        emit log_named_uint("known answer verify gas", gasUsed);
        assertLe(gasUsed, KNOWN_ANSWER_GAS_CEILING);
    }

    function test_verify_inadmissibleBottomCounterGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        answer.signature[BOTTOM_LAYER_START] ^= 0x01;
        uint256 gasUsed = verifyGas(answer.publicKey, answer.message, answer.signature, false);
        emit log_named_uint("inadmissible bottom counter verify gas", gasUsed);
        assertLe(gasUsed, INADMISSIBLE_BOTTOM_COUNTER_GAS_CEILING);
    }

    function test_verify_wrongLengthGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        uint256 gasUsed = verifyGas(answer.publicKey, answer.message, "", false);
        emit log_named_uint("wrong length verify gas", gasUsed);
        assertLe(gasUsed, WRONG_LENGTH_GAS_CEILING);
    }

    function testFuzz_verify_rejectsAnySingleByteChange(uint256 offset, uint8 change) public view {
        offset = bound(offset, 0, SIGNATURE_LENGTH - 1);
        change = uint8(bound(change, 1, type(uint8).max));
        KnownAnswer memory answer = knownAnswer();
        answer.signature[offset] ^= bytes1(change);
        assertFalse(verifies(answer.publicKey, answer.message, answer.signature));
    }

    function testFuzz_verify_rejectsAnyOtherPublicKey(bytes32 high, bytes8 low) public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory publicKey = bytes.concat(high, low);
        vm.assume(keccak256(publicKey) != keccak256(answer.publicKey));
        assertFalse(verifies(publicKey, answer.message, answer.signature));
    }

    function testFuzz_verify_rejectsAnyOtherMessage(bytes32 high, bytes8 low) public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory message = bytes.concat(high, low);
        vm.assume(keccak256(message) != keccak256(answer.message));
        assertFalse(verifies(answer.publicKey, message, answer.signature));
    }

    function testFuzz_verify_returnsFalseForAnyOtherLength(uint256 length) public view {
        length = bound(length, 0, 3 * SIGNATURE_LENGTH);
        vm.assume(length != SIGNATURE_LENGTH);
        KnownAnswer memory answer = knownAnswer();
        assertFalse(verifies(answer.publicKey, answer.message, resized(answer.signature, length)));
    }

    function testFuzz_verify_returnsFalseForArbitraryInputs(
        bytes32 P,
        bytes32 root,
        bytes32 m0,
        bytes32 m1,
        bytes memory sig
    ) public view {
        assertFalse(verdictOf(abi.encodeCall(ILeanSphincsVerifier.verify, (P, root, m0, m1, sig))));
    }

    function testFuzz_verify_returnsFalseForArbitrarySignatures(bytes32 high, bytes8 low, bytes32 seed) public view {
        bytes memory sig = new bytes(SIGNATURE_LENGTH);
        for (uint256 i; i < SIGNATURE_LENGTH; ++i) {
            if (i % 32 == 0) seed = keccak256(abi.encode(seed));
            sig[i] = seed[i % 32];
        }
        assertFalse(verifies(bytes.concat(high, low), bytes.concat(low, high), sig));
    }

    function verifies(bytes memory publicKey, bytes memory message, bytes memory sig) private view returns (bool) {
        return verdictOf(verifyCalldata(publicKey, message, sig));
    }

    /// @notice The gas of a typed call of verify, as Safu's owner makes it, after checking its verdict.
    function verifyGas(bytes memory publicKey, bytes memory message, bytes memory sig, bool verdict)
        private
        view
        returns (uint256 gasUsed)
    {
        bool verified = verifier.verify(
            word(publicKey, 0, NODE_LENGTH),
            word(publicKey, NODE_LENGTH, NODE_LENGTH),
            word(message, 0, 32),
            word(message, 32, MESSAGE_LENGTH - 32),
            sig
        );
        gasUsed = vm.lastFrameGas().gasTotalUsed;
        assertEq(verified, verdict);
    }

    function verdictOf(bytes memory data) private view returns (bool) {
        (bool success, bytes memory result) = address(verifier).staticcall(data);
        assertTrue(success);
        assertEq(result.length, 32);
        return abi.decode(result, (bool));
    }

    function assertRejectsChangesAt(uint256[] memory offsets) private view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory sig = answer.signature;
        for (uint256 i; i < offsets.length; ++i) {
            sig[offsets[i]] ^= 0x01;
            assertFalse(verifies(answer.publicKey, answer.message, sig), vm.toString(offsets[i]));
            sig[offsets[i]] ^= 0x01;
        }
        assertTrue(verifies(answer.publicKey, answer.message, sig));
    }

    function everyByte(uint256 start, uint256 length) private pure returns (uint256[] memory offsets) {
        offsets = new uint256[](length);
        for (uint256 i; i < length; ++i) {
            offsets[i] = start + i;
        }
    }

    function sectionEnds(uint256 start, uint256 count, uint256 stride) private pure returns (uint256[] memory offsets) {
        offsets = new uint256[](2 * count);
        for (uint256 i; i < count; ++i) {
            offsets[2 * i] = start + i * stride;
            offsets[2 * i + 1] = start + i * stride + NODE_LENGTH - 1;
        }
    }

    function forsPathNodeBytes(uint256 within) private pure returns (uint256[] memory offsets) {
        offsets = new uint256[](FORS_TREES * FORS_HEIGHT);
        for (uint256 tree; tree < FORS_TREES; ++tree) {
            for (uint256 node; node < FORS_HEIGHT; ++node) {
                offsets[tree * FORS_HEIGHT + node] =
                    FORS_START + tree * FORS_TREE_LENGTH + (1 + node) * NODE_LENGTH + within;
            }
        }
    }

    function slice(bytes memory data, uint256 start) private pure returns (bytes memory out) {
        out = new bytes(data.length - start);
        for (uint256 i; i < out.length; ++i) {
            out[i] = data[start + i];
        }
    }

    function resized(bytes memory data, uint256 length) private pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i; i < length && i < data.length; ++i) {
            out[i] = data[i];
        }
    }
}
