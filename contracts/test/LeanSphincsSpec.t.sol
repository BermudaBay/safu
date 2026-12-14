// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks the executable leanSPHINCS specification against Safu's n20 test vectors and leanVM's layout.
contract LeanSphincsSpecTest is Test, LeanSphincsFixtures {
    uint256 private constant N = 20;
    uint256 private constant V = 40;
    uint256 private constant LAYERS = 3;
    uint256 private constant FORS_TREES = 17;
    uint256 private constant LOWER_HEIGHT = 5;
    uint256 private constant CHAIN_END = 15;
    uint256 private constant TARGET_SUM = 375;
    uint256 private constant PUBLIC_KEY_LENGTH = 40;
    uint256 private constant MESSAGE_LENGTH = 40;
    uint256 private constant SIGNATURE_LENGTH = 6772;
    uint256 private constant DIGIT_SUM_CASES = 6;

    LeanSphincsSpec private spec;

    function setUp() public {
        spec = new LeanSphincsSpec();
    }

    function test_verify_acceptsTheKnownAnswer() public view {
        KnownAnswer memory answer = knownAnswer();
        assertTrue(specVerifies(answer.publicKey, answer.message, answer.signature));
    }

    function test_verify_rejectsEveryRejectCase() public {
        vm.pauseGasMetering();
        RejectCase[] memory cases = rejectCases();
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            assertFalse(specVerifies(c.publicKey, c.message, c.signature), c.name);
        }
    }

    /// The digit_sum cases reach the public key's root once the target-sum check is skipped: one layer's codeword
    /// sums to one less or one more than the target, so that check alone rejects them.
    function test_verify_rejectsTheDigitSumCasesOnlyForTheirSum() public {
        vm.pauseGasMetering();
        RejectCase[] memory cases = rejectCases();
        uint256 checked;
        for (uint256 i; i < cases.length; ++i) {
            RejectCase memory c = cases[i];
            if (!startsWith(c.name, "digit_sum_")) continue;
            (bytes20 root, uint256[LAYERS] memory sums) = rootOfAnySum(c.publicKey, c.message, c.signature);
            assertEq(root, bytes20(slice(c.publicKey, N, N)), c.name);
            uint256 layer = uint8(bytes(c.name)[bytes(c.name).length - 1]) - uint8(bytes1("0"));
            uint256 sum = startsWith(c.name, "digit_sum_374_") ? TARGET_SUM - 1 : TARGET_SUM + 1;
            for (uint256 l; l < LAYERS; ++l) {
                assertEq(sums[l], l == layer ? sum : TARGET_SUM, c.name);
            }
            ++checked;
        }
        assertEq(checked, DIGIT_SUM_CASES);
    }

    function testFuzz_verify_rejectsTheKnownAnswerWithAnyBitFlipped(uint256 bit) public view {
        KnownAnswer memory answer = knownAnswer();
        bit = bound(bit, 0, (PUBLIC_KEY_LENGTH + MESSAGE_LENGTH + SIGNATURE_LENGTH) * 8 - 1);
        uint256 index = bit / 8;
        bytes1 mask = bytes1(uint8(1 << (bit % 8)));
        if (index < PUBLIC_KEY_LENGTH) {
            answer.publicKey[index] ^= mask;
        } else if (index < PUBLIC_KEY_LENGTH + MESSAGE_LENGTH) {
            answer.message[index - PUBLIC_KEY_LENGTH] ^= mask;
        } else {
            answer.signature[index - PUBLIC_KEY_LENGTH - MESSAGE_LENGTH] ^= mask;
        }
        assertFalse(specVerifies(answer.publicKey, answer.message, answer.signature));
    }

    function testFuzz_verify_rejectsTheKnownAnswerAtAnyOtherLength(uint256 length) public view {
        length = bound(length, 0, 2 * SIGNATURE_LENGTH);
        vm.assume(length != SIGNATURE_LENGTH);
        KnownAnswer memory answer = knownAnswer();
        assertFalse(specVerifies(answer.publicKey, answer.message, slice(answer.signature, 0, length)));
    }

    /// P and root are 20 bytes and m1 8 bytes at the start of their words: a nonzero bit after any of them rejects.
    function testFuzz_verify_rejectsANonzeroBitAfterTheKeyHalvesOrTheMessage(uint256 which, uint256 bit) public view {
        KnownAnswer memory answer = knownAnswer();
        bytes32[4] memory words = [
            word(answer.publicKey, 0, N),
            word(answer.publicKey, N, N),
            word(answer.message, 0, 32),
            word(answer.message, 32, MESSAGE_LENGTH - 32)
        ];
        which = [uint256(0), 1, 3][bound(which, 0, 2)];
        uint256 used = which == 3 ? MESSAGE_LENGTH - 32 : N;
        words[which] |= bytes32(uint256(1) << bound(bit, 0, 8 * (32 - used) - 1));
        assertFalse(spec.verify(words[0], words[1], words[2], words[3], answer.signature));
    }

    function test_adrs_matchesTheLeanVmAddressLayout() public view {
        assertEq(
            spec.adrs(2, 0x0102030405060708, 2, 0x090a0b0c, 0x0d0e0f10, 0x11121314),
            bytes22(0x02_0102030405060708_02_090a0b0c_0d0e0f10_11121314)
        );
    }

    function test_frame_isTheContextFramedAsPureSlhDsa() public view {
        assertEq(spec.frame(), bytes.concat(hex"0012", "leanSPHINCS:160-v1"));
    }

    function test_hMsg_isOneKeccakCallOnTheFramedMessage() public view {
        bytes20 r = bytes20(hex"1111111111111111111111111111111111111111");
        bytes20 pkSeed = bytes20(hex"0102030405060708090a0b0c0d0e0f1011121314");
        bytes20 root = bytes20(hex"2222222222222222222222222222222222222222");
        bytes memory message = slice(knownAnswer().message, 0, MESSAGE_LENGTH);
        bytes memory x = bytes.concat(r, pkSeed, root, hex"0012", "leanSPHINCS:160-v1", message);
        assertEq(x.length, 120);
        assertEq(spec.hMsg(r, pkSeed, root, message), bytes.concat(keccak256(x)));
    }

    /// The FORS leaves from bits 0 to 169 (bytes 0 to 21), the bottom tree from bytes 22 to 25 modulo 2^25, the leaf
    /// from byte 26 modulo 2^5; the last 6 bits of byte 21 and bytes 27 to 31 are not read.
    function test_digestFields_readsTheTreeIndexModulo2To25AndTheLeafFromByte26() public view {
        bytes memory digest = new bytes(32);
        (digest[22], digest[23], digest[24], digest[25], digest[26]) = (0xff, 0x12, 0x34, 0x56, 0x78);
        (digest[0], digest[1], digest[20], digest[21]) = (0xc0, 0x40, 0x00, 0x7f);
        for (uint256 i = 27; i < 32; ++i) {
            digest[i] = 0xff;
        }
        (uint64 idx, uint256[FORS_TREES] memory leaves) = spec.digestFields(digest);
        assertEq(idx, (uint64(0x1123456) << 5) | 0x18);
        assertEq(leaves[0], 0x301);
        assertEq(leaves[FORS_TREES - 1], 1);
    }

    function test_codeword_readsDigitsMostSignificantFirst() public view {
        (, uint256[V] memory x) = spec.codeword(bytes20(hex"f000000000000000000000000000000000000001"));
        assertEq(x[0], 15);
        assertEq(x[V - 1], 1);
        for (uint256 i = 1; i < V - 1; ++i) {
            assertEq(x[i], 0);
        }
    }

    function test_codeword_admitsExactlyTheTargetSum() public view {
        // 36 nines and f, f, f, 6: 324 + 51 = 375
        (bool admissible,) = spec.codeword(bytes20(hex"999999999999999999999999999999999999fff6"));
        assertTrue(admissible);
        (admissible,) = spec.codeword(bytes20(hex"999999999999999999999999999999999999fff5"));
        assertFalse(admissible);
        (admissible,) = spec.codeword(bytes20(hex"999999999999999999999999999999999999fff7"));
        assertFalse(admissible);
    }

    /// scheme.rs tests root_of_any_sum: verify without the target-sum check, the root reached and each layer's sum.
    function rootOfAnySum(bytes memory publicKey, bytes memory message, bytes memory sig)
        public
        view
        returns (bytes20 node, uint256[LAYERS] memory sums)
    {
        bytes20 pkSeed = bytes20(publicKey);
        (uint64 idx, uint256[FORS_TREES] memory leaves) =
            spec.digestFields(spec.hMsg(bytes20(sig), pkSeed, bytes20(slice(publicKey, N, N)), message));
        node = spec.forsRecover(pkSeed, idx, leaves, sig);
        for (uint256 layer; layer < LAYERS; ++layer) {
            LeanSphincsSpec.OtsKey memory key = spec.otsKeyOfIndex(layer, idx);
            uint256 offset = N + FORS_TREES * 11 * N + layer * (4 + V * N + LOWER_HEIGHT * N);
            (, uint256[V] memory x) = spec.encode(pkSeed, key, node, uint32(bytes4(slice(sig, offset, 4))));
            bytes20[] memory ends = new bytes20[](V);
            for (uint256 i; i < V; ++i) {
                sums[layer] += x[i];
                bytes20 value = bytes20(slice(sig, offset + 4 + i * N, N));
                ends[i] = spec.chain(pkSeed, key, i, x[i], CHAIN_END - x[i], value);
            }
            node = spec.treeFold(pkSeed, key, spec.wotsLeafHash(pkSeed, key, ends), sig);
        }
    }

    function specVerifies(bytes memory publicKey, bytes memory message, bytes memory sig) private view returns (bool) {
        (bool success, bytes memory result) = address(spec).staticcall(verifyCalldata(publicKey, message, sig));
        assertTrue(success);
        return abi.decode(result, (bool));
    }

    function startsWith(string memory text, string memory prefix) private pure returns (bool) {
        bytes memory t = bytes(text);
        bytes memory p = bytes(prefix);
        if (t.length < p.length) return false;
        return keccak256(slice(t, 0, p.length)) == keccak256(p);
    }

    function slice(bytes memory data, uint256 start, uint256 length) private pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i; i < length && start + i < data.length; ++i) {
            out[i] = data[start + i];
        }
    }
}
