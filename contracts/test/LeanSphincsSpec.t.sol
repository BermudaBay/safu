// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {KnownAnswer, LeanSphincsFixtures, RejectCase} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {LeanSphincsSpec} from "./spec/LeanSphincsSpec.sol";

/// Checks the executable leanSPHINCS specification against leanVM pull request #1076's test vectors and layout.
contract LeanSphincsSpecTest is Test, LeanSphincsFixtures {
    uint256 private constant N = 18;
    uint256 private constant V = 36;
    uint256 private constant LAYERS = 3;
    uint256 private constant FORS_TREES = 16;
    uint256 private constant LOWER_HEIGHT = 5;
    uint256 private constant CHAIN_END = 15;
    uint256 private constant TARGET_SUM = 340;
    uint256 private constant PUBLIC_KEY_LENGTH = 36;
    uint256 private constant MESSAGE_LENGTH = 36;
    uint256 private constant SIGNATURE_LENGTH = 5646;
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
            (bytes18 root, uint256[LAYERS] memory sums) = rootOfAnySum(c.publicKey, c.message, c.signature);
            assertEq(root, bytes18(slice(c.publicKey, N, N)), c.name);
            uint256 layer = uint8(bytes(c.name)[bytes(c.name).length - 1]) - uint8(bytes1("0"));
            uint256 sum = startsWith(c.name, "digit_sum_339_") ? TARGET_SUM - 1 : TARGET_SUM + 1;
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

    /// P and root are 18 bytes and m1 4 bytes at the start of their words: a nonzero bit after any of them rejects.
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
        assertEq(spec.frame(), bytes.concat(hex"0028", "leanSPHINCS:n18:h5.5.18:k16a10w16v36T340"));
    }

    function test_hMsg_isOneKeccakCallOnTheFramedMessage() public view {
        bytes18 r = bytes18(uint144(0x111111111111111111111111111111111111));
        bytes18 pkSeed = bytes18(uint144(0x0102030405060708090a0b0c0d0e0f101112));
        bytes18 root = bytes18(uint144(0x222222222222222222222222222222222222));
        bytes memory message = slice(knownAnswer().message, 0, MESSAGE_LENGTH);
        bytes memory x = bytes.concat(r, pkSeed, root, hex"0028", "leanSPHINCS:n18:h5.5.18:k16a10w16v36T340", message);
        assertEq(x.length, 132);
        assertEq(spec.hMsg(r, pkSeed, root, message), bytes.concat(keccak256(x)));
    }

    /// The FORS leaves from bytes 0 to 19, the bottom tree from bytes 20 to 22 modulo 2^23, the leaf from byte 23
    /// modulo 2^5; bytes 24 to 31 are not read.
    function test_digestFields_readsTheTreeIndexModulo2To23AndTheLeafFromByte23() public view {
        bytes memory digest = new bytes(32);
        (digest[20], digest[21], digest[22], digest[23]) = (0xff, 0x12, 0x34, 0x56);
        (digest[0], digest[1], digest[19]) = (0xc0, 0x40, 0x01);
        for (uint256 i = 24; i < 32; ++i) {
            digest[i] = 0xff;
        }
        (uint64 idx, uint256[FORS_TREES] memory leaves) = spec.digestFields(digest);
        assertEq(idx, (uint64(0x7f1234) << 5) | 0x16);
        assertEq(leaves[0], 0x301);
        assertEq(leaves[FORS_TREES - 1], 1);
    }

    function test_codeword_readsDigitsMostSignificantFirst() public view {
        (, uint256[V] memory x) = spec.codeword(bytes18(uint144(0xf00000000000000000000000000000000001)));
        assertEq(x[0], 15);
        assertEq(x[V - 1], 1);
        for (uint256 i = 1; i < V - 1; ++i) {
            assertEq(x[i], 0);
        }
    }

    function test_codeword_admitsExactlyTheTargetSum() public view {
        // 32 nines and f, f, f, 7: 288 + 52 = 340
        (bool admissible,) = spec.codeword(bytes18(uint144(0x99999999999999999999999999999999fff7)));
        assertTrue(admissible);
        (admissible,) = spec.codeword(bytes18(uint144(0x99999999999999999999999999999999fff6)));
        assertFalse(admissible);
        (admissible,) = spec.codeword(bytes18(uint144(0x99999999999999999999999999999999fff8)));
        assertFalse(admissible);
    }

    /// scheme.rs tests root_of_any_sum: verify without the target-sum check, the root reached and each layer's sum.
    function rootOfAnySum(bytes memory publicKey, bytes memory message, bytes memory sig)
        public
        view
        returns (bytes18 node, uint256[LAYERS] memory sums)
    {
        bytes18 pkSeed = bytes18(publicKey);
        (uint64 idx, uint256[FORS_TREES] memory leaves) =
            spec.digestFields(spec.hMsg(bytes18(sig), pkSeed, bytes18(slice(publicKey, N, N)), message));
        node = spec.forsRecover(pkSeed, idx, leaves, sig);
        for (uint256 layer; layer < LAYERS; ++layer) {
            LeanSphincsSpec.OtsKey memory key = spec.otsKeyOfIndex(layer, idx);
            uint256 offset = N + FORS_TREES * 11 * N + layer * (4 + V * N + LOWER_HEIGHT * N);
            (, uint256[V] memory x) = spec.encode(pkSeed, key, node, uint32(bytes4(slice(sig, offset, 4))));
            bytes18[] memory ends = new bytes18[](V);
            for (uint256 i; i < V; ++i) {
                sums[layer] += x[i];
                bytes18 value = bytes18(slice(sig, offset + 4 + i * N, N));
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
