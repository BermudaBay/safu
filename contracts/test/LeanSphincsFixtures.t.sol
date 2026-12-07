// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {
    KeyGenCase,
    KnownAnswer,
    LeanSphincsFixtures,
    SignCase,
    VerifyCase
} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";

/// Checks the leanSPHINCS fixtures: case names, input and output lengths, rejections, verdicts and the known answer.
contract LeanSphincsFixturesTest is Test, LeanSphincsFixtures {
    uint256 private constant SEED_LENGTH = 32;
    uint256 private constant MESSAGE_LENGTH = 32;
    uint256 private constant PUBLIC_KEY_LENGTH = 32;
    uint256 private constant SIGNATURE_LENGTH = 7740;

    function test_keyGenCases_namesAndLengths() public view {
        string[4] memory names =
            ["key_gen_known_answer", "key_gen_long_seed", "key_gen_short_seed", "key_gen_zero_seed"];
        KeyGenCase[] memory cases = keyGenCases();
        assertEq(cases.length, names.length);
        uint256 rejected;
        for (uint256 i; i < cases.length; ++i) {
            KeyGenCase memory c = cases[i];
            assertEq(c.name, names[i]);
            assertEq(c.rejected, c.seed.length != SEED_LENGTH, c.name);
            assertEq(c.publicKey.length, c.rejected ? 0 : PUBLIC_KEY_LENGTH, c.name);
            if (c.rejected) ++rejected;
        }
        assertEq(rejected, 2);
    }

    function test_signCases_namesAndLengths() public view {
        string[5] memory names =
            ["sign_known_answer", "sign_short_message", "sign_short_seed", "sign_zero_message", "sign_zero_seed"];
        SignCase[] memory cases = signCases();
        assertEq(cases.length, names.length);
        uint256 rejected;
        for (uint256 i; i < cases.length; ++i) {
            SignCase memory c = cases[i];
            assertEq(c.name, names[i]);
            assertEq(c.rejected, c.seed.length != SEED_LENGTH || c.message.length != MESSAGE_LENGTH, c.name);
            assertEq(c.signature.length, c.rejected ? 0 : SIGNATURE_LENGTH, c.name);
            if (c.rejected) ++rejected;
        }
        assertEq(rejected, 2);
    }

    function test_verifyCases_namesLengthsAndVerdicts() public view {
        string[26] memory names = [
            "verify_long_signature",
            "verify_other_key",
            "verify_short_message",
            "verify_short_public_key",
            "verify_short_signature",
            "verify_tampered_bottom_chain_value",
            "verify_tampered_bottom_counter",
            "verify_tampered_bottom_sibling",
            "verify_tampered_fors_path_node",
            "verify_tampered_fors_secret",
            "verify_tampered_middle_chain_value",
            "verify_tampered_middle_counter",
            "verify_tampered_middle_sibling",
            "verify_tampered_randomizer",
            "verify_tampered_top_chain_value",
            "verify_tampered_top_counter",
            "verify_tampered_top_last_sibling",
            "verify_tampered_top_sibling",
            "verify_valid_known_answer",
            "verify_valid_zero_message",
            "verify_valid_zero_seed",
            "verify_wrong_message",
            "verify_wrong_pk_seed",
            "verify_wrong_root",
            "verify_zeroed_fors_secret",
            "verify_zeroed_top_last_sibling"
        ];
        VerifyCase[] memory cases = verifyCases();
        assertEq(cases.length, names.length);
        uint256 rejected;
        uint256 verifying;
        for (uint256 i; i < cases.length; ++i) {
            VerifyCase memory c = cases[i];
            assertEq(c.name, names[i]);
            assertEq(
                c.rejected,
                c.publicKey.length != PUBLIC_KEY_LENGTH || c.message.length != MESSAGE_LENGTH
                    || c.signature.length != SIGNATURE_LENGTH,
                c.name
            );
            assertFalse(c.rejected && c.verifies, c.name);
            if (c.rejected) ++rejected;
            if (c.verifies) ++verifying;
        }
        assertEq(rejected, 4);
        assertEq(verifying, 3);
    }

    function test_verifyingCases_comeFromSignAndKeyGenCases() public view {
        KeyGenCase[] memory keyGen = keyGenCases();
        SignCase[] memory sign = signCases();
        VerifyCase[] memory verify = verifyCases();
        for (uint256 i; i < verify.length; ++i) {
            if (verify[i].verifies) assertTrue(isSigned(verify[i], sign, keyGen), verify[i].name);
        }
    }

    function test_knownAnswer_inputsAndLengths() public view {
        KnownAnswer memory answer = knownAnswer();
        assertEq(answer.seed.length, SEED_LENGTH);
        assertEq(answer.message.length, MESSAGE_LENGTH);
        for (uint256 i; i < SEED_LENGTH; ++i) {
            assertEq(uint8(answer.seed[i]), uint8(37 * i + 11));
            assertEq(uint8(answer.message[i]), uint8(7 * i + 3));
        }
        assertEq(answer.publicKey.length, PUBLIC_KEY_LENGTH);
        assertEq(answer.signature.length, SIGNATURE_LENGTH);
    }

    function test_knownAnswer_equalsTheEthLibKnownAnswerCases() public view {
        KnownAnswer memory answer = knownAnswer();
        KeyGenCase memory keyGen = keyGenCases()[0];
        SignCase memory sign = signCases()[0];
        VerifyCase memory verify = verifyCases()[18];
        assertEq(keyGen.name, "key_gen_known_answer");
        assertEq(keyGen.seed, answer.seed);
        assertEq(keyGen.publicKey, answer.publicKey);
        assertEq(sign.name, "sign_known_answer");
        assertEq(sign.seed, answer.seed);
        assertEq(sign.message, answer.message);
        assertEq(sign.signature, answer.signature);
        assertEq(verify.name, "verify_valid_known_answer");
        assertEq(verify.publicKey, answer.publicKey);
        assertEq(verify.message, answer.message);
        assertEq(verify.signature, answer.signature);
        assertTrue(verify.verifies);
    }

    function isSigned(VerifyCase memory verify, SignCase[] memory sign, KeyGenCase[] memory keyGen)
        private
        pure
        returns (bool)
    {
        for (uint256 i; i < sign.length; ++i) {
            if (keccak256(sign[i].message) != keccak256(verify.message)) continue;
            if (keccak256(sign[i].signature) != keccak256(verify.signature)) continue;
            for (uint256 j; j < keyGen.length; ++j) {
                if (
                    keccak256(keyGen[j].seed) == keccak256(sign[i].seed)
                        && keccak256(keyGen[j].publicKey) == keccak256(verify.publicKey)
                ) return true;
            }
        }
        return false;
    }
}
