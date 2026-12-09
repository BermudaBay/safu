// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 Nicolas Consigny <nicolas@ethereum.org>
pragma solidity 0.8.39;

import {ILeanSphincsVerifier} from "./ILeanSphincsVerifier.sol";

/// @notice Port of partylikeits1983/leanSPHINCS 8c06e0d to leanSPHINCS as leanVM pull request #1076 (23fc2ef)
/// implements it, leanSPHINCS:n18:h8.8.10:k28a10:w4v72T142.
/// @dev Memory: P[0..18) and ADRSc[0..22) of the working hashes are bytes 0x18..0x40; the word at 0x20 holds
/// P[8..18) and the address, so one mstore sets both. F hashes 0x18..0x52, H 0x18..0x64 with the left child at
/// 0x40 and the right at 0x52. The FORS roots and the chain ends follow a second P and ADRSc at 0x80..0xa8, value i
/// at 0xa8 + 18 i; values are written in order, so each 32-byte mstore's tail is overwritten by the next value.
contract LeanSphincsVerifier is ILeanSphincsVerifier {
    /// @inheritdoc ILeanSphincsVerifier
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata sig)
        external
        pure
        returns (bool)
    {
        assembly {
            function chainBlock(digits, adrs, chain, end) {
                switch shr(6, digits)
                case 3 { mstore(end, calldataload(chain)) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0000000002))
                    mstore(0x40, calldataload(chain))
                    mstore(end, keccak256(0x18, 0x3a))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0000000001))
                    mstore(0x40, calldataload(chain))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(end, keccak256(0x18, 0x3a))
                }
                default {
                    mstore(0x20, adrs)
                    mstore(0x40, calldataload(chain))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(end, keccak256(0x18, 0x3a))
                }
                switch and(shr(4, digits), 3)
                case 3 { mstore(add(end, 18), calldataload(add(chain, 18))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0100000002))
                    mstore(0x40, calldataload(add(chain, 18)))
                    mstore(add(end, 18), keccak256(0x18, 0x3a))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0100000001))
                    mstore(0x40, calldataload(add(chain, 18)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 18), keccak256(0x18, 0x3a))
                }
                default {
                    mstore(0x20, or(adrs, 0x0100000000))
                    mstore(0x40, calldataload(add(chain, 18)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 18), keccak256(0x18, 0x3a))
                }
                switch and(shr(2, digits), 3)
                case 3 { mstore(add(end, 36), calldataload(add(chain, 36))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0200000002))
                    mstore(0x40, calldataload(add(chain, 36)))
                    mstore(add(end, 36), keccak256(0x18, 0x3a))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0200000001))
                    mstore(0x40, calldataload(add(chain, 36)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 36), keccak256(0x18, 0x3a))
                }
                default {
                    mstore(0x20, or(adrs, 0x0200000000))
                    mstore(0x40, calldataload(add(chain, 36)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 36), keccak256(0x18, 0x3a))
                }
                switch and(digits, 3)
                case 3 { mstore(add(end, 54), calldataload(add(chain, 54))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0300000002))
                    mstore(0x40, calldataload(add(chain, 54)))
                    mstore(add(end, 54), keccak256(0x18, 0x3a))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0300000001))
                    mstore(0x40, calldataload(add(chain, 54)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 54), keccak256(0x18, 0x3a))
                }
                default {
                    mstore(0x20, or(adrs, 0x0300000000))
                    mstore(0x40, calldataload(add(chain, 54)))
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x18, 0x3a))
                    mstore8(0x3f, 2)
                    mstore(add(end, 54), keccak256(0x18, 0x3a))
                }
            }

            function storeForsKey(keyAdrs, forsSig, digest, digest1) {
                let treeAdrs := or(keyAdrs, shl(96, 3))
                for { let tree := 0 } lt(tree, 28) { tree := add(tree, 1) } {
                    if eq(tree, 25) { digest := or(digest, shr(6, digest1)) }
                    let index := or(shl(10, tree), shr(246, digest))
                    digest := shl(10, digest)
                    let opening := add(forsSig, mul(198, tree))
                    mstore(0x20, or(treeAdrs, index))
                    mstore(0x40, calldataload(opening))
                    {
                        let slot := add(0x40, mul(18, and(index, 1)))
                        mstore(slot, keccak256(0x18, 0x3a))
                        mstore(0x20, or(treeAdrs, or(0x0100000000, shr(1, index))))
                        calldatacopy(sub(0x92, slot), add(opening, 18), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(1, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0200000000, shr(2, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 18), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(2, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0300000000, shr(3, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 36), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(3, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0400000000, shr(4, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 54), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(4, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0500000000, shr(5, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 72), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(5, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0600000000, shr(6, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 90), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(6, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0700000000, shr(7, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 108), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(7, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0800000000, shr(8, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 126), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(8, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0900000000, shr(9, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 144), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(9, index), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0a00000000, shr(10, index))))
                        calldatacopy(sub(0x92, slot), add(add(opening, 18), 162), 18)
                    }
                    mstore(add(0xa8, mul(18, tree)), keccak256(0x18, 0x4c))
                }
                mstore(0x88, or(keyAdrs, shl(96, 4)))
                mstore(0x40, keccak256(0x80, 0x220))
            }

            function storeLayerRoot(layerAdrs, leaf, height, layerSig) {
                let keyAdrs := or(layerAdrs, shl(64, leaf))
                mstore(0x20, or(keyAdrs, shl(96, 7)))
                calldatacopy(0x52, layerSig, 4)
                let encoding := keccak256(0x18, 0x3e)
                {
                    let digits := shr(112, encoding)
                    let sums :=
                        add(and(digits, 0x333333333333333333333333333333333333), and(shr(2, digits), 0x333333333333333333333333333333333333))
                    sums := and(add(sums, shr(4, sums)), 0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f)
                    if iszero(eq(and(shr(136, mul(sums, 0x010101010101010101010101010101010101)), 0xff), 142)) {
                        mstore(0x00, 0)
                        return(0x00, 0x20)
                    }
                }
                let chains := add(layerSig, 4)
                chainBlock(byte(0, encoding), keyAdrs, chains, 0xa8)
                chainBlock(byte(1, encoding), or(keyAdrs, 0x0400000000), add(chains, 72), 0xf0)
                chainBlock(byte(2, encoding), or(keyAdrs, 0x0800000000), add(chains, 144), 0x138)
                chainBlock(byte(3, encoding), or(keyAdrs, 0x0c00000000), add(chains, 216), 0x180)
                chainBlock(byte(4, encoding), or(keyAdrs, 0x1000000000), add(chains, 288), 0x1c8)
                chainBlock(byte(5, encoding), or(keyAdrs, 0x1400000000), add(chains, 360), 0x210)
                chainBlock(byte(6, encoding), or(keyAdrs, 0x1800000000), add(chains, 432), 0x258)
                chainBlock(byte(7, encoding), or(keyAdrs, 0x1c00000000), add(chains, 504), 0x2a0)
                chainBlock(byte(8, encoding), or(keyAdrs, 0x2000000000), add(chains, 576), 0x2e8)
                chainBlock(byte(9, encoding), or(keyAdrs, 0x2400000000), add(chains, 648), 0x330)
                chainBlock(byte(10, encoding), or(keyAdrs, 0x2800000000), add(chains, 720), 0x378)
                chainBlock(byte(11, encoding), or(keyAdrs, 0x2c00000000), add(chains, 792), 0x3c0)
                chainBlock(byte(12, encoding), or(keyAdrs, 0x3000000000), add(chains, 864), 0x408)
                chainBlock(byte(13, encoding), or(keyAdrs, 0x3400000000), add(chains, 936), 0x450)
                chainBlock(byte(14, encoding), or(keyAdrs, 0x3800000000), add(chains, 1008), 0x498)
                chainBlock(byte(15, encoding), or(keyAdrs, 0x3c00000000), add(chains, 1080), 0x4e0)
                chainBlock(byte(16, encoding), or(keyAdrs, 0x4000000000), add(chains, 1152), 0x528)
                chainBlock(byte(17, encoding), or(keyAdrs, 0x4400000000), add(chains, 1224), 0x570)
                mstore(0x88, or(keyAdrs, shl(96, 1)))
                let path := add(layerSig, 1300)
                let treeAdrs := or(layerAdrs, shl(96, 2))
                {
                    let slot := add(0x40, mul(18, and(leaf, 1)))
                    mstore(slot, keccak256(0x80, 0x538))
                    mstore(0x20, or(treeAdrs, or(0x0100000000, shr(1, leaf))))
                    calldatacopy(sub(0x92, slot), path, 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(1, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0200000000, shr(2, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 18), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(2, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0300000000, shr(3, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 36), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(3, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0400000000, shr(4, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 54), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(4, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0500000000, shr(5, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 72), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(5, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0600000000, shr(6, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 90), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(6, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0700000000, shr(7, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 108), 18)
                }
                {
                    let slot := add(0x40, mul(18, and(shr(7, leaf), 1)))
                    mstore(slot, keccak256(0x18, 0x4c))
                    mstore(0x20, or(treeAdrs, or(0x0800000000, shr(8, leaf))))
                    calldatacopy(sub(0x92, slot), add(path, 126), 18)
                }
                if eq(height, 10) {
                    {
                        let slot := add(0x40, mul(18, and(shr(8, leaf), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0900000000, shr(9, leaf))))
                        calldatacopy(sub(0x92, slot), add(path, 144), 18)
                    }
                    {
                        let slot := add(0x40, mul(18, and(shr(9, leaf), 1)))
                        mstore(slot, keccak256(0x18, 0x4c))
                        mstore(0x20, or(treeAdrs, or(0x0a00000000, shr(10, leaf))))
                        calldatacopy(sub(0x92, slot), add(path, 162), 18)
                    }
                }
                mstore(0x40, keccak256(0x18, 0x4c))
            }

            if iszero(and(and(eq(publicKey.length, 36), eq(message.length, 36)), eq(sig.length, 9930))) {
                mstore(0x00, 0)
                return(0x00, 0x20)
            }
            // H_msg over X = R ‖ PK.seed ‖ PK.root ‖ FRAME ‖ M, at 0x80..0x104.
            calldatacopy(0x80, sig.offset, 18)
            calldatacopy(0x92, publicKey.offset, 36)
            mstore(0xb6, 0x00286c65616e535048494e43533a6e31383a68382e382e31303a6b3238613130)
            mstore(0xd6, 0x3a77347637325431343200000000000000000000000000000000000000000000)
            calldatacopy(0xe0, message.offset, 36)
            let digest0 := keccak256(0x80, 132)
            mstore8(0x104, 1)
            let digest1 := keccak256(0x80, 133)
            let bottomTree := and(shr(208, digest1), 0x3ffff)
            let bottomLeaf := byte(6, digest1)
            calldatacopy(0x18, publicKey.offset, 8)
            calldatacopy(0x80, publicKey.offset, 18)
            let pTail := shl(176, shr(176, calldataload(add(publicKey.offset, 8))))
            storeForsKey(or(pTail, or(shl(104, bottomTree), shl(64, bottomLeaf))), add(sig.offset, 18), digest0, digest1)
            storeLayerRoot(or(pTail, shl(104, bottomTree)), bottomLeaf, 8, add(sig.offset, 5562))
            storeLayerRoot(
                or(pTail, or(shl(168, 1), shl(104, shr(8, bottomTree)))),
                and(bottomTree, 0xff),
                8,
                add(sig.offset, 7006)
            )
            storeLayerRoot(or(pTail, shl(168, 2)), shr(8, bottomTree), 10, add(sig.offset, 8450))
            mstore(0x00, eq(shr(112, mload(0x40)), shr(112, calldataload(add(publicKey.offset, 18)))))
            return(0x00, 0x20)
        }
    }
}
