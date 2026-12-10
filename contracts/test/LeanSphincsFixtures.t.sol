// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";

/// Checks the leanSPHINCS fixtures: the known answer's inputs and lengths, and how each reject case departs from it.
contract LeanSphincsFixturesTest is Test, LeanSphincsFixtures {
    uint256 private constant SEED_LENGTH = 32;
    uint256 private constant MESSAGE_LENGTH = 36;
    uint256 private constant PUBLIC_KEY_LENGTH = 36;
    uint256 private constant SIGNATURE_LENGTH = 5646;
    uint256 private constant N = 18;
    uint256 private constant COUNTER_LENGTH = 4;
    uint256 private constant CHAINS = 36;
    uint256 private constant FORS_END = 3186;
    uint256 private constant MIDDLE_LAYER_START = 3928;
    uint256 private constant TOP_LAYER_START = 4670;

    function test_knownAnswer_inputsAndLengths() public view {
        KnownAnswer memory answer = knownAnswer();
        assertEq(answer.seed.length, SEED_LENGTH);
        assertEq(answer.message.length, MESSAGE_LENGTH);
        for (uint256 i; i < SEED_LENGTH; ++i) {
            assertEq(uint8(answer.seed[i]), uint8(37 * i + 11));
        }
        for (uint256 i; i < MESSAGE_LENGTH; ++i) {
            assertEq(uint8(answer.message[i]), uint8(7 * i + 3));
        }
        assertEq(answer.publicKey.length, PUBLIC_KEY_LENGTH);
        assertEq(answer.signature.length, SIGNATURE_LENGTH);
    }

    function test_rejectCases_namesAndLengths() public view {
        string[21] memory names = [
            "pk_seed",
            "pk_root",
            "message",
            "randomizer",
            "first_fors_secret",
            "last_fors_path_node",
            "counter_0",
            "last_chain_value_0",
            "last_path_node_0",
            "counter_1",
            "last_chain_value_1",
            "last_path_node_1",
            "counter_2",
            "last_chain_value_2",
            "last_path_node_2",
            "digit_sum_339_0",
            "digit_sum_341_0",
            "digit_sum_339_1",
            "digit_sum_341_1",
            "digit_sum_339_2",
            "digit_sum_341_2"
        ];
        RejectCase[] memory cases = rejectCases();
        assertEq(cases.length, names.length);
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertEq(c.name, names[i]);
            assertEq(c.publicKey.length, PUBLIC_KEY_LENGTH, c.name);
            assertEq(c.message.length, MESSAGE_LENGTH, c.name);
            assertEq(c.signature.length, SIGNATURE_LENGTH, c.name);
        }
    }

    /// Every case but digit_sum is the known answer with one bit flipped, at the byte its name gives.
    function test_rejectCases_flipOneBitOfTheKnownAnswer() public view {
        uint256[15] memory flippedAt = [
            uint256(0),
            N,
            PUBLIC_KEY_LENGTH,
            PUBLIC_KEY_LENGTH + MESSAGE_LENGTH,
            PUBLIC_KEY_LENGTH + MESSAGE_LENGTH + N,
            PUBLIC_KEY_LENGTH + MESSAGE_LENGTH + FORS_END - 1,
            signatureByte(FORS_END + COUNTER_LENGTH - 1),
            signatureByte(FORS_END + COUNTER_LENGTH + CHAINS * N - 1),
            signatureByte(MIDDLE_LAYER_START - 1),
            signatureByte(MIDDLE_LAYER_START + COUNTER_LENGTH - 1),
            signatureByte(MIDDLE_LAYER_START + COUNTER_LENGTH + CHAINS * N - 1),
            signatureByte(TOP_LAYER_START - 1),
            signatureByte(TOP_LAYER_START + COUNTER_LENGTH - 1),
            signatureByte(TOP_LAYER_START + COUNTER_LENGTH + CHAINS * N - 1),
            signatureByte(SIGNATURE_LENGTH - 1)
        ];
        bytes memory known = joined(knownAnswer());
        RejectCase[] memory cases = rejectCases();
        for (uint256 i; i < flippedAt.length; ++i) {
            bytes memory flipped = bytes.concat(known);
            flipped[flippedAt[i]] ^= 0x01;
            assertEq(joined(cases[i]), flipped, cases[i].name);
        }
    }

    /// A digit_sum case changes only one layer's counter and chain values.
    function test_rejectCases_digitSumChangesOneLayersCounterAndChains() public view {
        KnownAnswer memory answer = knownAnswer();
        RejectCase[] memory cases = rejectCases();
        uint256[3] memory starts = [FORS_END, MIDDLE_LAYER_START, TOP_LAYER_START];
        for (uint256 i = 15; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertEq(c.publicKey, answer.publicKey, c.name);
            assertEq(c.message, answer.message, c.name);
            uint256 start = starts[(i - 15) / 2];
            uint256 end = start + COUNTER_LENGTH + CHAINS * N;
            bool changed;
            for (uint256 j; j < SIGNATURE_LENGTH; ++j) {
                if (c.signature[j] == answer.signature[j]) continue;
                assertTrue(j >= start && j < end, c.name);
                changed = true;
            }
            assertTrue(changed, c.name);
        }
    }

    function signatureByte(uint256 offset) private pure returns (uint256) {
        return PUBLIC_KEY_LENGTH + MESSAGE_LENGTH + offset;
    }

    function joined(KnownAnswer memory answer) private pure returns (bytes memory) {
        return bytes.concat(answer.publicKey, answer.message, answer.signature);
    }

    function joined(RejectCase memory c) private pure returns (bytes memory) {
        return bytes.concat(c.publicKey, c.message, c.signature);
    }
}
