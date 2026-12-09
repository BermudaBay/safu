// SPDX-License-Identifier: MIT
// SPDX-FileCopyrightText: 2026 Nicolas Consigny <nicolas@ethereum.org>
pragma solidity 0.8.39;

import {ILeanSphincsVerifier} from "./ILeanSphincsVerifier.sol";

/// @notice Port of partylikeits1983/leanSPHINCS 8c06e0d to leanSPHINCS as leanVM b813e67 implements it.
contract LeanSphincsVerifier is ILeanSphincsVerifier {
    /// @inheritdoc ILeanSphincsVerifier
    function verify(bytes32 publicKey, bytes32 message, bytes calldata sig) external pure returns (bool) {
        assembly {
            function chainBlock(digits, adrs, chain, end) {
                switch shr(6, digits)
                case 3 { mstore(end, calldataload(chain)) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0000000002))
                    mstore(0x40, calldataload(chain))
                    mstore(end, keccak256(0x10, 0x40))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0000000001))
                    mstore(0x40, calldataload(chain))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(end, keccak256(0x10, 0x40))
                }
                default {
                    mstore(0x20, adrs)
                    mstore(0x40, calldataload(chain))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(end, keccak256(0x10, 0x40))
                }
                switch and(shr(4, digits), 3)
                case 3 { mstore(add(end, 16), calldataload(add(chain, 16))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0100000002))
                    mstore(0x40, calldataload(add(chain, 16)))
                    mstore(add(end, 16), keccak256(0x10, 0x40))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0100000001))
                    mstore(0x40, calldataload(add(chain, 16)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 16), keccak256(0x10, 0x40))
                }
                default {
                    mstore(0x20, or(adrs, 0x0100000000))
                    mstore(0x40, calldataload(add(chain, 16)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 16), keccak256(0x10, 0x40))
                }
                switch and(shr(2, digits), 3)
                case 3 { mstore(add(end, 32), calldataload(add(chain, 32))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0200000002))
                    mstore(0x40, calldataload(add(chain, 32)))
                    mstore(add(end, 32), keccak256(0x10, 0x40))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0200000001))
                    mstore(0x40, calldataload(add(chain, 32)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 32), keccak256(0x10, 0x40))
                }
                default {
                    mstore(0x20, or(adrs, 0x0200000000))
                    mstore(0x40, calldataload(add(chain, 32)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 32), keccak256(0x10, 0x40))
                }
                switch and(digits, 3)
                case 3 { mstore(add(end, 48), calldataload(add(chain, 48))) }
                case 2 {
                    mstore(0x20, or(adrs, 0x0300000002))
                    mstore(0x40, calldataload(add(chain, 48)))
                    mstore(add(end, 48), keccak256(0x10, 0x40))
                }
                case 1 {
                    mstore(0x20, or(adrs, 0x0300000001))
                    mstore(0x40, calldataload(add(chain, 48)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 48), keccak256(0x10, 0x40))
                }
                default {
                    mstore(0x20, or(adrs, 0x0300000000))
                    mstore(0x40, calldataload(add(chain, 48)))
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 1)
                    mstore(0x40, keccak256(0x10, 0x40))
                    mstore8(0x3f, 2)
                    mstore(add(end, 48), keccak256(0x10, 0x40))
                }
            }

            function storeForsKey(keyAdrs, forsSig, digest) {
                let treeAdrs := or(keyAdrs, shl(96, 3))
                for { let tree := 0 } lt(tree, 24) { tree := add(tree, 1) } {
                    let index := or(shl(10, tree), shr(246, digest))
                    digest := shl(10, digest)
                    let sideOffsets := shl(4, index)
                    let opening := add(forsSig, mul(176, tree))
                    mstore(0x20, or(treeAdrs, index))
                    mstore(0x40, calldataload(opening))
                    {
                        let slot := or(0x40, and(sideOffsets, 0x10))
                        mstore(slot, keccak256(0x10, 0x40))
                        mstore(0x20, or(treeAdrs, or(0x0100000000, shr(1, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 16), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(1, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0200000000, shr(2, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 32), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(2, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0300000000, shr(3, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 48), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(3, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0400000000, shr(4, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 64), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(4, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0500000000, shr(5, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 80), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(5, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0600000000, shr(6, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 96), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(6, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0700000000, shr(7, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 112), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(7, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0800000000, shr(8, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 128), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(8, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0900000000, shr(9, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 144), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(9, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0a00000000, shr(10, index))))
                        calldatacopy(xor(slot, 0x10), add(opening, 160), 0x10)
                    }
                    mstore(add(0xa0, shl(4, tree)), keccak256(0x10, 0x50))
                }
                mstore(0x80, or(keyAdrs, shl(96, 4)))
                mstore(0x40, keccak256(0x70, 0x1b0))
            }

            function storeLayerRoot(layerAdrs, leaf, height, layerSig) {
                let keyAdrs := or(layerAdrs, shl(64, leaf))
                mstore(0x20, or(keyAdrs, shl(96, 7)))
                calldatacopy(0x50, layerSig, 4)
                let encoding := keccak256(0x10, 0x44)
                {
                    let digits := shr(128, encoding)
                    let sums :=
                        add(
                            and(digits, 0x33333333333333333333333333333333),
                            and(shr(2, digits), 0x33333333333333333333333333333333)
                        )
                    sums := and(add(sums, shr(4, sums)), 0x0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f)
                    if iszero(eq(and(shr(120, mul(sums, 0x01010101010101010101010101010101)), 0xff), 128)) {
                        mstore(0x00, 0)
                        return(0x00, 0x20)
                    }
                }
                let chains := add(layerSig, 4)
                chainBlock(byte(0, encoding), keyAdrs, chains, 0xa0)
                chainBlock(byte(1, encoding), or(keyAdrs, 0x0400000000), add(chains, 64), 0xe0)
                chainBlock(byte(2, encoding), or(keyAdrs, 0x0800000000), add(chains, 128), 0x120)
                chainBlock(byte(3, encoding), or(keyAdrs, 0x0c00000000), add(chains, 192), 0x160)
                chainBlock(byte(4, encoding), or(keyAdrs, 0x1000000000), add(chains, 256), 0x1a0)
                chainBlock(byte(5, encoding), or(keyAdrs, 0x1400000000), add(chains, 320), 0x1e0)
                chainBlock(byte(6, encoding), or(keyAdrs, 0x1800000000), add(chains, 384), 0x220)
                chainBlock(byte(7, encoding), or(keyAdrs, 0x1c00000000), add(chains, 448), 0x260)
                chainBlock(byte(8, encoding), or(keyAdrs, 0x2000000000), add(chains, 512), 0x2a0)
                chainBlock(byte(9, encoding), or(keyAdrs, 0x2400000000), add(chains, 576), 0x2e0)
                chainBlock(byte(10, encoding), or(keyAdrs, 0x2800000000), add(chains, 640), 0x320)
                chainBlock(byte(11, encoding), or(keyAdrs, 0x2c00000000), add(chains, 704), 0x360)
                chainBlock(byte(12, encoding), or(keyAdrs, 0x3000000000), add(chains, 768), 0x3a0)
                chainBlock(byte(13, encoding), or(keyAdrs, 0x3400000000), add(chains, 832), 0x3e0)
                chainBlock(byte(14, encoding), or(keyAdrs, 0x3800000000), add(chains, 896), 0x420)
                chainBlock(byte(15, encoding), or(keyAdrs, 0x3c00000000), add(chains, 960), 0x460)
                let sideOffsets := shl(4, leaf)
                mstore(0x80, or(keyAdrs, shl(96, 1)))
                let path := add(layerSig, 1028)
                let treeAdrs := or(layerAdrs, shl(96, 2))
                {
                    let slot := or(0x40, and(sideOffsets, 0x10))
                    mstore(slot, keccak256(0x70, 0x430))
                    mstore(0x20, or(treeAdrs, or(0x0100000000, shr(1, leaf))))
                    calldatacopy(xor(slot, 0x10), path, 0x10)
                }
                {
                    let slot := or(0x40, and(shr(1, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0200000000, shr(2, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 16), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(2, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0300000000, shr(3, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 32), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(3, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0400000000, shr(4, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 48), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(4, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0500000000, shr(5, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 64), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(5, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0600000000, shr(6, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 80), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(6, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0700000000, shr(7, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 96), 0x10)
                }
                {
                    let slot := or(0x40, and(shr(7, sideOffsets), 0x10))
                    mstore(slot, keccak256(0x10, 0x50))
                    mstore(0x20, or(treeAdrs, or(0x0800000000, shr(8, leaf))))
                    calldatacopy(xor(slot, 0x10), add(path, 112), 0x10)
                }
                if eq(height, 10) {
                    {
                        let slot := or(0x40, and(shr(8, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0900000000, shr(9, leaf))))
                        calldatacopy(xor(slot, 0x10), add(path, 128), 0x10)
                    }
                    {
                        let slot := or(0x40, and(shr(9, sideOffsets), 0x10))
                        mstore(slot, keccak256(0x10, 0x50))
                        mstore(0x20, or(treeAdrs, or(0x0a00000000, shr(10, leaf))))
                        calldatacopy(xor(slot, 0x10), add(path, 144), 0x10)
                    }
                }
                mstore(0x40, keccak256(0x10, 0x50))
            }

            if iszero(eq(sig.length, 7740)) {
                mstore(0x00, 0)
                return(0x00, 0x20)
            }
            mstore(0x00, calldataload(sig.offset))
            mstore(0x10, publicKey)
            mstore(0x30, message)
            mstore(0x50, 0)
            let digest0 := keccak256(0x00, 0x54)
            mstore8(0x53, 1)
            let digest1 := keccak256(0x00, 0x54)
            mstore(0x70, publicKey)
            let bottomTree := and(or(shl(8, digest0), byte(0, digest1)), 0x3ffff)
            let bottomLeaf := byte(1, digest1)
            storeForsKey(or(shl(128, bottomTree), shl(64, bottomLeaf)), add(sig.offset, 16), digest0)
            storeLayerRoot(shl(128, bottomTree), bottomLeaf, 8, add(sig.offset, 4240))
            storeLayerRoot(
                or(shl(224, 1), shl(128, shr(8, bottomTree))),
                and(bottomTree, 0xff),
                8,
                add(sig.offset, 5396)
            )
            storeLayerRoot(shl(224, 2), shr(8, bottomTree), 10, add(sig.offset, 6552))
            mstore(0x00, eq(shr(128, mload(0x40)), and(publicKey, 0xffffffffffffffffffffffffffffffff)))
            return(0x00, 0x20)
        }
    }
}
