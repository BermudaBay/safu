// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {LeanSphincsSpec} from "../../spec/LeanSphincsSpec.sol";

/// An all-zero leanSPHINCS key around top leaf 677, whose signatures only the codeword's target sum can reject.
library LeanSphincsOneLeafKey {
    uint32 internal constant LEAF = 677;
    bytes16 internal constant RANDOMIZER = bytes16(uint128(1896));
    uint32 internal constant BOTTOM_COUNTER = 36006;
    uint32 internal constant MIDDLE_COUNTER = 3514;
    bytes16 internal constant MIDDLE_ROOT = 0xb622203ae5dd6fe6d47045cd50abbfd9;
    bytes16 internal constant ROOT = 0x1e044cedccf1b0dd4d06b5a06035aa0b;
    uint32 internal constant TOP_COUNTER = 23417;
    uint32 internal constant TOP_COUNTER_SUM_127 = 4322;
    uint32 internal constant TOP_COUNTER_SUM_129 = 14809;

    uint256 private constant N = 16;
    uint256 private constant V = 64;
    uint256 private constant FORS_TREES = 24;
    uint256 private constant FORS_HEIGHT = 10;
    uint256 private constant BOTTOM_HEIGHT = 8;
    uint256 private constant MIDDLE_HEIGHT = 8;
    uint256 private constant TOP_HEIGHT = 10;

    function topKey() internal pure returns (LeanSphincsSpec.OtsKey memory) {
        return LeanSphincsSpec.OtsKey({layer: 2, tree: 0, leaf: LEAF});
    }

    function publicKey() internal pure returns (bytes32) {
        return bytes32(uint256(uint128(ROOT)));
    }

    function topChainValues(LeanSphincsSpec spec, bytes16 middleRoot, uint32 topCounter)
        internal
        pure
        returns (bytes16[] memory values)
    {
        (, uint256[V] memory x) = spec.encode(0, topKey(), middleRoot, topCounter);
        values = new bytes16[](V);
        for (uint256 i; i < V; ++i) {
            values[i] = spec.chain(0, topKey(), i, 0, x[i], 0);
        }
    }

    function signature(LeanSphincsSpec spec, uint32 topCounter) internal pure returns (bytes memory) {
        return signature(spec, RANDOMIZER, BOTTOM_COUNTER, MIDDLE_COUNTER, MIDDLE_ROOT, topCounter);
    }

    function signature(
        LeanSphincsSpec spec,
        bytes16 randomizer,
        uint32 bottomCounter,
        uint32 middleCounter,
        bytes16 middleRoot,
        uint32 topCounter
    ) internal pure returns (bytes memory) {
        bytes16[] memory values = topChainValues(spec, middleRoot, topCounter);
        bytes memory topChains;
        for (uint256 i; i < V; ++i) {
            topChains = bytes.concat(topChains, values[i]);
        }
        return bytes.concat(
            randomizer,
            new bytes(FORS_TREES * (1 + FORS_HEIGHT) * N),
            bytes4(bottomCounter),
            new bytes((V + BOTTOM_HEIGHT) * N),
            bytes4(middleCounter),
            new bytes((V + MIDDLE_HEIGHT) * N),
            bytes4(topCounter),
            topChains,
            new bytes(TOP_HEIGHT * N)
        );
    }
}
