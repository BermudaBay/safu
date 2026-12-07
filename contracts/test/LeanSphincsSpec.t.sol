// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {KnownAnswer, LeanSphincsFixtures, VerifyCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsOneLeafKey} from "./fixtures/leansphincs/LeanSphincsOneLeafKey.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks the executable leanSPHINCS specification against leanVM b813e67's test vectors and verification rules.
contract LeanSphincsSpecTest is Test, LeanSphincsFixtures {
    uint256 private constant V = 64;
    uint256 private constant CHAIN_END = 3;
    uint256 private constant TARGET_SUM = 128;
    uint256 private constant PUBLIC_KEY_LENGTH = 32;
    uint256 private constant MESSAGE_LENGTH = 32;
    uint256 private constant SIGNATURE_LENGTH = 7740;

    LeanSphincsSpec private spec;

    function setUp() public {
        spec = new LeanSphincsSpec();
    }

    function test_verify_givesEveryVerifyCaseItsVerdict() public {
        vm.pauseGasMetering();
        VerifyCase[] memory cases = verifyCases();
        for (uint256 i; i < cases.length; ++i) {
            VerifyCase memory c = cases[i];
            if (c.publicKey.length != PUBLIC_KEY_LENGTH || c.message.length != MESSAGE_LENGTH) {
                assertTrue(c.rejected, c.name);
                continue;
            }
            assertEq(spec.verify(bytes32(c.publicKey), bytes32(c.message), c.signature), c.verifies, c.name);
        }
    }

    function test_verify_acceptsTheKnownAnswer() public view {
        KnownAnswer memory answer = knownAnswer();
        assertTrue(spec.verify(bytes32(answer.publicKey), bytes32(answer.message), answer.signature));
    }

    function testFuzz_verify_rejectsTheKnownAnswerWithAnyBitFlipped(uint256 bit) public view {
        KnownAnswer memory answer = knownAnswer();
        bit = bound(bit, 0, (PUBLIC_KEY_LENGTH + MESSAGE_LENGTH + SIGNATURE_LENGTH) * 8 - 1);
        uint256 index = bit / 8;
        bytes1 mask = bytes1(uint8(1 << (bit % 8)));
        bytes32 publicKey = bytes32(answer.publicKey);
        bytes32 message = bytes32(answer.message);
        bytes memory signature = answer.signature;
        if (index < PUBLIC_KEY_LENGTH) {
            publicKey ^= bytes32(mask) >> (8 * index);
        } else if (index < PUBLIC_KEY_LENGTH + MESSAGE_LENGTH) {
            message ^= bytes32(mask) >> (8 * (index - PUBLIC_KEY_LENGTH));
        } else {
            signature[index - PUBLIC_KEY_LENGTH - MESSAGE_LENGTH] ^= mask;
        }
        assertFalse(spec.verify(publicKey, message, signature));
    }

    function testFuzz_verify_rejectsTheKnownAnswerAtAnyOtherLength(uint256 length) public view {
        length = bound(length, 0, 2 * SIGNATURE_LENGTH);
        vm.assume(length != SIGNATURE_LENGTH);
        KnownAnswer memory answer = knownAnswer();
        bytes memory signature = new bytes(length);
        for (uint256 i; i < length && i < SIGNATURE_LENGTH; ++i) {
            signature[i] = answer.signature[i];
        }
        assertFalse(spec.verify(bytes32(answer.publicKey), bytes32(answer.message), signature));
    }

    function test_verify_acceptsAOneLeafKeySignature() public view {
        assertEq(oneLeafPublicKey(), LeanSphincsOneLeafKey.publicKey());
        assertTrue(
            spec.verify(
                LeanSphincsOneLeafKey.publicKey(),
                bytes32(0),
                LeanSphincsOneLeafKey.signature(spec, LeanSphincsOneLeafKey.TOP_COUNTER)
            )
        );
    }

    function test_verify_rejectsAOneLeafKeySignatureWhoseTopCodewordSumsTo127() public view {
        assertOnlyTheTargetSumRejects(LeanSphincsOneLeafKey.TOP_COUNTER_SUM_127, TARGET_SUM - 1);
    }

    function test_verify_rejectsAOneLeafKeySignatureWhoseTopCodewordSumsTo129() public view {
        assertOnlyTheTargetSumRejects(LeanSphincsOneLeafKey.TOP_COUNTER_SUM_129, TARGET_SUM + 1);
    }

    function test_adrs_matchesTheLeanVmAddressLayout() public view {
        assertEq(
            spec.adrs(2, 0x010203040506, 3, 0x0708090a, 0x0b0c0d0e, 0x0f101112),
            0x00000002_00000000_00000102_03040506_00000003_0708090a_0b0c0d0e_0f101112
        );
    }

    function test_codeword_readsChunksMostSignificantFirst() public view {
        (, uint256[64] memory x) = spec.codeword(0xc0000000000000000000000000000001);
        assertEq(x[0], 3);
        assertEq(x[V - 1], 1);
        for (uint256 i = 1; i < V - 1; ++i) {
            assertEq(x[i], 0);
        }
    }

    function test_codeword_admitsExactlyTheTargetSum() public view {
        (bool admissible,) = spec.codeword(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa);
        assertTrue(admissible);
        (admissible,) = spec.codeword(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa9);
        assertFalse(admissible);
        (admissible,) = spec.codeword(0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab);
        assertFalse(admissible);
    }

    function assertOnlyTheTargetSumRejects(uint32 topCounter, uint256 sum) private view {
        LeanSphincsSpec.OtsKey memory topKey = LeanSphincsOneLeafKey.topKey();
        (bool admissible, uint256[64] memory x) = spec.encode(0, topKey, LeanSphincsOneLeafKey.MIDDLE_ROOT, topCounter);
        assertFalse(admissible);
        assertEq(sumOf(x), sum);
        bytes16[] memory values =
            LeanSphincsOneLeafKey.topChainValues(spec, LeanSphincsOneLeafKey.MIDDLE_ROOT, topCounter);
        bytes16[] memory ends = oneLeafChainEnds();
        for (uint256 i; i < V; ++i) {
            assertEq(spec.chain(0, topKey, i, x[i], CHAIN_END - x[i], values[i]), ends[i]);
        }
        assertFalse(
            spec.verify(
                LeanSphincsOneLeafKey.publicKey(), bytes32(0), LeanSphincsOneLeafKey.signature(spec, topCounter)
            )
        );
    }

    function oneLeafPublicKey() private view returns (bytes32) {
        LeanSphincsSpec.OtsKey memory topKey = LeanSphincsOneLeafKey.topKey();
        bytes16 leaf = spec.wotsLeafHash(0, topKey, oneLeafChainEnds());
        bytes16 root = spec.treeFold(0, topKey, leaf, new bytes(SIGNATURE_LENGTH));
        return bytes32(uint256(uint128(root)));
    }

    function oneLeafChainEnds() private view returns (bytes16[] memory ends) {
        ends = new bytes16[](V);
        for (uint256 i; i < V; ++i) {
            ends[i] = spec.chain(0, LeanSphincsOneLeafKey.topKey(), i, 0, CHAIN_END, 0);
        }
    }

    function sumOf(uint256[64] memory x) private pure returns (uint256 sum) {
        for (uint256 i; i < V; ++i) {
            sum += x[i];
        }
    }
}
