// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {ILeanSphincsVerifier} from "../src/verifier/ILeanSphincsVerifier.sol";
import {LeanSphincsVerifier} from "../src/verifier/LeanSphincsVerifier.sol";
import {KnownAnswer, LeanSphincsFixtures, VerifyCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";

/// Checks LeanSphincsVerifier against the leanVM vectors, changed inputs, wrong lengths and its gas.
contract LeanSphincsVerifierTest is Test, LeanSphincsFixtures {
    uint256 private constant PUBLIC_KEY_LENGTH = 32;
    uint256 private constant MESSAGE_LENGTH = 32;
    uint256 private constant SIGNATURE_LENGTH = 7740;
    uint256 private constant CALLDATA_SIGNATURE_START = 4 + 4 * 32;
    uint256 private constant BYTES32_VERIFY_CASES = 24;
    uint256 private constant NODE_LENGTH = 16;
    uint256 private constant FORS_START = 16;
    uint256 private constant FORS_TREES = 24;
    uint256 private constant FORS_TREE_LENGTH = 176;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant BOTTOM_LAYER_START = 4240;
    uint256 private constant MIDDLE_LAYER_START = 5396;
    uint256 private constant TOP_LAYER_START = 6552;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 64;
    uint256 private constant PATH_START = COUNTER_LENGTH + CHAINS * NODE_LENGTH;
    uint256 private constant BOTTOM_HEIGHT = 8;
    uint256 private constant MIDDLE_HEIGHT = 8;
    uint256 private constant TOP_HEIGHT = 10;
    uint256 private constant KNOWN_ANSWER_GAS_CEILING = 77_000;
    uint256 private constant INADMISSIBLE_BOTTOM_COUNTER_GAS_CEILING = 39_000;
    uint256 private constant WRONG_LENGTH_GAS_CEILING = 500;

    ILeanSphincsVerifier private verifier;

    modifier skippedUnderCoverage() {
        vm.skip(vm.isContext(VmSafe.ForgeContext.Coverage), "coverage builds without the optimizer");
        _;
    }

    function setUp() public {
        verifier = new LeanSphincsVerifier();
    }

    function test_verify_matchesEveryVerifyCase() public view {
        VerifyCase[] memory cases = verifyCases();
        uint256 checked;
        for (uint256 i; i < cases.length; ++i) {
            VerifyCase memory c = cases[i];
            if (c.publicKey.length != PUBLIC_KEY_LENGTH || c.message.length != MESSAGE_LENGTH) {
                assertTrue(c.rejected, c.name);
                continue;
            }
            assertEq(verifies(bytes32(c.publicKey), bytes32(c.message), c.signature), c.verifies, c.name);
            ++checked;
        }
        assertEq(checked, BYTES32_VERIFY_CASES);
    }

    function test_verify_acceptsTheKnownAnswer() public view {
        KnownAnswer memory answer = knownAnswer();
        assertTrue(verifies(bytes32(answer.publicKey), bytes32(answer.message), answer.signature));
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

    function test_verify_rejectsAChangeAtTheEndsOfEveryTopPathNode() public view {
        assertRejectsChangesAt(sectionEnds(TOP_LAYER_START + PATH_START, TOP_HEIGHT, NODE_LENGTH));
    }

    function test_verify_rejectsAChangeToTheLastByte() public view {
        assertRejectsChangesAt(everyByte(SIGNATURE_LENGTH - 1, 1));
    }

    function test_verify_rejectsAChangeToAnyPublicKeyByte() public view {
        KnownAnswer memory answer = knownAnswer();
        for (uint256 i; i < PUBLIC_KEY_LENGTH; ++i) {
            bytes32 publicKey = bytes32(answer.publicKey) ^ bytes32(uint256(1) << (8 * i));
            assertFalse(verifier.verify(publicKey, bytes32(answer.message), answer.signature), vm.toString(i));
        }
    }

    function test_verify_rejectsAChangeToAnyMessageByte() public view {
        KnownAnswer memory answer = knownAnswer();
        for (uint256 i; i < MESSAGE_LENGTH; ++i) {
            bytes32 message = bytes32(answer.message) ^ bytes32(uint256(1) << (8 * i));
            assertFalse(verifier.verify(bytes32(answer.publicKey), message, answer.signature), vm.toString(i));
        }
    }

    function test_verify_rejectsThePublicKeyWithItsHalvesSwapped() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes32 publicKey = bytes32(answer.publicKey);
        assertFalse(verifier.verify((publicKey << 128) | (publicKey >> 128), bytes32(answer.message), answer.signature));
    }

    function test_verify_returnsFalseForWrongLengths() public view {
        KnownAnswer memory answer = knownAnswer();
        uint256[5] memory lengths = [uint256(0), 1, SIGNATURE_LENGTH - 1, SIGNATURE_LENGTH + 1, 20_000];
        for (uint256 i; i < lengths.length; ++i) {
            bytes memory sig = resized(answer.signature, lengths[i]);
            assertFalse(verifies(bytes32(answer.publicKey), bytes32(answer.message), sig), vm.toString(lengths[i]));
        }
    }

    function test_verify_ignoresCalldataAfterTheSignature() public view {
        KnownAnswer memory answer = knownAnswer();
        bytes memory data = bytes.concat(
            abi.encodeCall(
                ILeanSphincsVerifier.verify, (bytes32(answer.publicKey), bytes32(answer.message), answer.signature)
            ),
            bytes32(type(uint256).max)
        );
        for (uint256 i = CALLDATA_SIGNATURE_START + SIGNATURE_LENGTH; i < data.length; ++i) {
            data[i] = 0xff;
        }
        (bool success, bytes memory result) = address(verifier).staticcall(data);
        assertTrue(success);
        assertEq(result, abi.encode(true));
    }

    function test_verify_knownAnswerGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        assertTrue(verifier.verify(bytes32(answer.publicKey), bytes32(answer.message), answer.signature));
        uint256 gasUsed = vm.lastFrameGas().gasTotalUsed;
        emit log_named_uint("known answer verify gas", gasUsed);
        assertLe(gasUsed, KNOWN_ANSWER_GAS_CEILING);
    }

    function test_verify_inadmissibleBottomCounterGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        answer.signature[BOTTOM_LAYER_START] ^= 0x01;
        assertFalse(verifier.verify(bytes32(answer.publicKey), bytes32(answer.message), answer.signature));
        uint256 gasUsed = vm.lastFrameGas().gasTotalUsed;
        emit log_named_uint("inadmissible bottom counter verify gas", gasUsed);
        assertLe(gasUsed, INADMISSIBLE_BOTTOM_COUNTER_GAS_CEILING);
    }

    function test_verify_wrongLengthGasIsWithinTheCeiling() public skippedUnderCoverage {
        KnownAnswer memory answer = knownAnswer();
        assertFalse(verifier.verify(bytes32(answer.publicKey), bytes32(answer.message), ""));
        uint256 gasUsed = vm.lastFrameGas().gasTotalUsed;
        emit log_named_uint("wrong length verify gas", gasUsed);
        assertLe(gasUsed, WRONG_LENGTH_GAS_CEILING);
    }

    function testFuzz_verify_rejectsAnySingleByteChange(uint256 offset, uint8 change) public view {
        offset = bound(offset, 0, SIGNATURE_LENGTH - 1);
        change = uint8(bound(change, 1, type(uint8).max));
        KnownAnswer memory answer = knownAnswer();
        answer.signature[offset] ^= bytes1(change);
        assertFalse(verifier.verify(bytes32(answer.publicKey), bytes32(answer.message), answer.signature));
    }

    function testFuzz_verify_rejectsAnyOtherPublicKey(bytes32 publicKey) public view {
        KnownAnswer memory answer = knownAnswer();
        vm.assume(publicKey != bytes32(answer.publicKey));
        assertFalse(verifier.verify(publicKey, bytes32(answer.message), answer.signature));
    }

    function testFuzz_verify_rejectsAnyOtherMessage(bytes32 message) public view {
        KnownAnswer memory answer = knownAnswer();
        vm.assume(message != bytes32(answer.message));
        assertFalse(verifier.verify(bytes32(answer.publicKey), message, answer.signature));
    }

    function testFuzz_verify_returnsFalseForAnyOtherLength(uint256 length) public view {
        length = bound(length, 0, 3 * SIGNATURE_LENGTH);
        vm.assume(length != SIGNATURE_LENGTH);
        KnownAnswer memory answer = knownAnswer();
        assertFalse(verifies(bytes32(answer.publicKey), bytes32(answer.message), resized(answer.signature, length)));
    }

    function testFuzz_verify_returnsFalseForArbitraryInputs(bytes32 publicKey, bytes32 message, bytes memory sig)
        public
        view
    {
        assertFalse(verifies(publicKey, message, sig));
    }

    function testFuzz_verify_returnsFalseForArbitrarySignatures(bytes32 publicKey, bytes32 message, bytes32 seed)
        public
        view
    {
        bytes memory sig = new bytes(SIGNATURE_LENGTH);
        for (uint256 i; i < SIGNATURE_LENGTH; ++i) {
            if (i % 32 == 0) seed = keccak256(abi.encode(seed));
            sig[i] = seed[i % 32];
        }
        assertFalse(verifies(publicKey, message, sig));
    }

    function verifies(bytes32 publicKey, bytes32 message, bytes memory sig) private view returns (bool) {
        (bool success, bytes memory result) =
            address(verifier).staticcall(abi.encodeCall(ILeanSphincsVerifier.verify, (publicKey, message, sig)));
        assertTrue(success);
        assertEq(result.length, 32);
        return abi.decode(result, (bool));
    }

    function assertRejectsChangesAt(uint256[] memory offsets) private view {
        KnownAnswer memory answer = knownAnswer();
        bytes32 publicKey = bytes32(answer.publicKey);
        bytes32 message = bytes32(answer.message);
        bytes memory sig = answer.signature;
        for (uint256 i; i < offsets.length; ++i) {
            sig[offsets[i]] ^= 0x01;
            assertFalse(verifier.verify(publicKey, message, sig), vm.toString(offsets[i]));
            sig[offsets[i]] ^= 0x01;
        }
        assertTrue(verifier.verify(publicKey, message, sig));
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

    function resized(bytes memory sig, uint256 length) private pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i; i < length && i < sig.length; ++i) {
            out[i] = sig[i];
        }
    }
}
