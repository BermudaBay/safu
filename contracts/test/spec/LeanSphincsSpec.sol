// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {ILeanSphincsVerifier} from "../../src/verifier/ILeanSphincsVerifier.sol";

/// @notice Executable specification of leanSPHINCS verification as leanVM b813e67 crates/lean_sphincs implements it.
contract LeanSphincsSpec is ILeanSphincsVerifier {
    struct OtsKey {
        uint256 layer;
        uint64 tree;
        uint32 leaf;
    }

    uint256 internal constant N = 16;
    uint256 internal constant COUNTER_LEN = 4;
    uint256 internal constant W = 2;
    uint256 internal constant CHAIN_LEN = 1 << W;
    uint256 internal constant V = 64;
    uint256 internal constant TARGET_SUM = 128;
    uint256 internal constant LAYERS = 3;
    uint256 internal constant BOTTOM_HEIGHT = 8;
    uint256 internal constant MIDDLE_HEIGHT = 8;
    uint256 internal constant TOP_HEIGHT = 10;
    uint256 internal constant H = BOTTOM_HEIGHT + MIDDLE_HEIGHT + TOP_HEIGHT;
    uint256 internal constant FORS_TREES = 24;
    uint256 internal constant FORS_HEIGHT = 10;
    uint256 internal constant MD_BYTES = (FORS_TREES * FORS_HEIGHT + 7) / 8;
    uint256 internal constant TREE_INDEX_BYTES = (H - BOTTOM_HEIGHT + 7) / 8;
    uint256 internal constant LEAF_INDEX_BYTES = (BOTTOM_HEIGHT + 7) / 8;
    uint256 internal constant DIGEST_CALLS = (MD_BYTES + TREE_INDEX_BYTES + LEAF_INDEX_BYTES + 31) / 32;
    uint256 internal constant FORS_OPENING_SIZE = N + FORS_HEIGHT * N;
    uint256 internal constant SIG_SIZE = N + FORS_TREES * FORS_OPENING_SIZE + LAYERS * (COUNTER_LEN + V * N) + H * N;

    uint32 internal constant WOTS_HASH = 0;
    uint32 internal constant WOTS_PK = 1;
    uint32 internal constant TREE = 2;
    uint32 internal constant FORS_TREE = 3;
    uint32 internal constant FORS_ROOTS = 4;
    uint32 internal constant WOTS_ENC = 7;

    /// @notice scheme.rs verify: whether sig, of SIG_SIZE bytes, signs message under publicKey = PK.seed ‖ PK.root.
    function verify(bytes32 publicKey, bytes32 message, bytes calldata sig) external pure returns (bool) {
        if (sig.length != SIG_SIZE) return false;
        bytes16 pkSeed = bytes16(publicKey);
        bytes16 pkRoot = bytes16(publicKey << 128);
        (uint64 idx, uint256[FORS_TREES] memory leaves) =
            digestFields(hMsg(sigRandomizer(sig), pkSeed, pkRoot, message));
        bytes16 signed = forsRecover(pkSeed, idx, leaves, sig);
        for (uint256 layer; layer < LAYERS; ++layer) {
            OtsKey memory key = otsKeyOfIndex(layer, idx);
            (bool admissible, bytes16 leaf) = wotsLeaf(pkSeed, key, signed, sig);
            if (!admissible) return false;
            signed = treeFold(pkSeed, key, leaf, sig);
        }
        return signed == pkRoot;
    }

    /// @notice hash.rs Adrs: eight big-endian words, the tree address in bytes 8..16.
    function adrs(uint32 layer, uint64 tree, uint32 adrsType, uint32 keyPair, uint32 chainOrHeight, uint32 hashOrIndex)
        public
        pure
        returns (bytes32)
    {
        return bytes32(abi.encodePacked(layer, uint32(0), tree, adrsType, keyPair, chainOrHeight, hashOrIndex));
    }

    /// @notice wots.rs OtsKey::adrs: the key's address of type adrsType, its leaf the key pair, then two more words.
    function keyAdrs(OtsKey memory key, uint32 adrsType, uint32 chainOrHeight, uint32 hashOrIndex)
        public
        pure
        returns (bytes32)
    {
        return adrs(uint32(key.layer), key.tree, adrsType, key.leaf, chainOrHeight, hashOrIndex);
    }

    /// @notice hash.rs th: F, H and T_l, Trunc_n(keccak256(PK.seed ‖ ADRS ‖ payload)).
    function th(bytes16 pkSeed, bytes32 adrsWord, bytes memory payload) public pure returns (bytes16) {
        return bytes16(keccak256(abi.encodePacked(pkSeed, adrsWord, payload)));
    }

    /// @notice hash.rs h_msg: keccak256(R ‖ PK.seed ‖ PK.root ‖ M ‖ BE32(i)) for each call i, concatenated.
    function hMsg(bytes16 r, bytes16 pkSeed, bytes16 pkRoot, bytes32 message)
        public
        pure
        returns (bytes memory digest)
    {
        bytes memory z = abi.encodePacked(r, pkSeed, pkRoot, message);
        for (uint32 i; i < DIGEST_CALLS; ++i) {
            digest = bytes.concat(digest, keccak256(abi.encodePacked(z, i)));
        }
    }

    /// @notice scheme.rs digest_fields: the index, tree then bottom leaf, and the leaf of each FORS tree.
    function digestFields(bytes memory digest) public pure returns (uint64 idx, uint256[FORS_TREES] memory leaves) {
        for (uint256 c; c < FORS_TREES; ++c) {
            for (uint256 j; j < FORS_HEIGHT; ++j) {
                leaves[c] = (leaves[c] << 1) | bit(digest, FORS_HEIGHT * c + j);
            }
        }
        uint64 tree = bigEndian(digest, MD_BYTES, TREE_INDEX_BYTES, H - BOTTOM_HEIGHT);
        uint64 leaf = bigEndian(digest, MD_BYTES + TREE_INDEX_BYTES, LEAF_INDEX_BYTES, BOTTOM_HEIGHT);
        idx = (tree << uint64(BOTTOM_HEIGHT)) | leaf;
    }

    /// @notice wots.rs OtsKey::of_index: the one-time key of layer on the way up from bottom leaf idx.
    function otsKeyOfIndex(uint256 layer, uint64 idx) public pure returns (OtsKey memory) {
        uint256 height = layerHeight(layer);
        uint64 e = idx >> heightBelow(layer);
        return OtsKey({layer: layer, tree: e >> height, leaf: uint32(e & ((1 << height) - 1))});
    }

    /// @notice fors.rs fors_node_adrs: node j at height z of FORS tree c, its tree index counted across the trees.
    function forsNodeAdrs(uint64 idx, uint256 c, uint256 z, uint256 j) public pure returns (bytes32) {
        return keyAdrs(otsKeyOfIndex(0, idx), FORS_TREE, uint32(z), uint32((c << (FORS_HEIGHT - z)) + j));
    }

    /// @notice fors.rs fors_leaf: leaf s of FORS tree c, F of its secret.
    function forsLeaf(bytes16 pkSeed, uint64 idx, uint256 c, uint256 s, bytes16 secret) public pure returns (bytes16) {
        return th(pkSeed, forsNodeAdrs(idx, c, 0, s), abi.encodePacked(secret));
    }

    /// @notice fors.rs fors_node: node j at height z of FORS tree c, from its two children.
    function forsNode(bytes16 pkSeed, uint64 idx, uint256 c, uint256 z, uint256 j, bytes16 left, bytes16 right)
        public
        pure
        returns (bytes16)
    {
        return th(pkSeed, forsNodeAdrs(idx, c, z, j), abi.encodePacked(left, right));
    }

    /// @notice fors.rs fors_key: T_k over the roots of the FORS trees, the FORS public key.
    function forsKey(bytes16 pkSeed, uint64 idx, bytes16[] memory roots) public pure returns (bytes16) {
        return th(pkSeed, keyAdrs(otsKeyOfIndex(0, idx), FORS_ROOTS, 0, 0), flatten(roots));
    }

    /// @notice fors.rs fors_recover: the FORS public key that the openings in sig reach at leaves.
    function forsRecover(bytes16 pkSeed, uint64 idx, uint256[FORS_TREES] memory leaves, bytes calldata sig)
        public
        pure
        returns (bytes16)
    {
        bytes16[] memory roots = new bytes16[](FORS_TREES);
        for (uint256 c; c < FORS_TREES; ++c) {
            roots[c] = forsRoot(pkSeed, idx, c, leaves[c], sig);
        }
        return forsKey(pkSeed, idx, roots);
    }

    /// @notice wots.rs encode: the codeword of Trunc_n(keccak256(PK.seed ‖ ADRS_enc ‖ M ‖ BE32(counter))).
    function encode(bytes16 pkSeed, OtsKey memory key, bytes16 message, uint32 counter)
        public
        pure
        returns (bool admissible, uint256[V] memory x)
    {
        return codeword(th(pkSeed, keyAdrs(key, WOTS_ENC, 0, 0), abi.encodePacked(message, counter)));
    }

    /// @notice wots.rs codeword: base_2b of the digest, most significant first, admissible if it sums to TARGET_SUM.
    function codeword(bytes16 digest) public pure returns (bool admissible, uint256[V] memory x) {
        uint128 d = uint128(digest);
        uint256 sum;
        for (uint256 i; i < V; ++i) {
            x[i] = (d >> (W * (V - 1 - i))) & (CHAIN_LEN - 1);
            sum += x[i];
        }
        admissible = sum == TARGET_SUM;
    }

    /// @notice wots.rs chain: steps hashes up chain i from start; a step's hash address is the position it leaves.
    function chain(bytes16 pkSeed, OtsKey memory key, uint256 i, uint256 start, uint256 steps, bytes16 value)
        public
        pure
        returns (bytes16)
    {
        for (uint256 from = start; from < start + steps; ++from) {
            value = th(pkSeed, keyAdrs(key, WOTS_HASH, uint32(i), uint32(from)), abi.encodePacked(value));
        }
        return value;
    }

    /// @notice wots.rs wots_leaf_hash: T_v over the chain ends, the Merkle leaf of a one-time key.
    function wotsLeafHash(bytes16 pkSeed, OtsKey memory key, bytes16[] memory ends) public pure returns (bytes16) {
        return th(pkSeed, keyAdrs(key, WOTS_PK, 0, 0), flatten(ends));
    }

    /// @notice wots.rs wots_leaf: the leaf that the one-time signature of key's layer in sig recovers, if admissible.
    function wotsLeaf(bytes16 pkSeed, OtsKey memory key, bytes16 message, bytes calldata sig)
        public
        pure
        returns (bool, bytes16)
    {
        (bool admissible, uint256[V] memory x) = encode(pkSeed, key, message, sigCounter(sig, key.layer));
        if (!admissible) return (false, bytes16(0));
        return (true, wotsLeafHash(pkSeed, key, chainEnds(pkSeed, key, x, sig)));
    }

    /// @notice scheme.rs node: node j at height z of key's tree, from its two children, the key pair word zero.
    function treeNode(bytes16 pkSeed, OtsKey memory key, uint256 z, uint256 j, bytes16 left, bytes16 right)
        public
        pure
        returns (bytes16)
    {
        return
            th(pkSeed, adrs(uint32(key.layer), key.tree, TREE, 0, uint32(z), uint32(j)), abi.encodePacked(left, right));
    }

    /// @notice scheme.rs tree_fold: the root that key's leaf and the path of key's layer in sig reach.
    function treeFold(bytes16 pkSeed, OtsKey memory key, bytes16 leaf, bytes calldata sig)
        public
        pure
        returns (bytes16 node)
    {
        node = leaf;
        for (uint256 z; z < layerHeight(key.layer); ++z) {
            (bytes16 left, bytes16 right) = children(key.leaf, z, node, sigPathNode(sig, key.layer, z));
            node = treeNode(pkSeed, key, z + 1, (key.leaf >> z) >> 1, left, right);
        }
    }

    function forsRoot(bytes16 pkSeed, uint64 idx, uint256 c, uint256 s, bytes calldata sig)
        internal
        pure
        returns (bytes16 node)
    {
        node = forsLeaf(pkSeed, idx, c, s, sigForsSecret(sig, c));
        for (uint256 z; z < FORS_HEIGHT; ++z) {
            (bytes16 left, bytes16 right) = children(s, z, node, sigForsPathNode(sig, c, z));
            node = forsNode(pkSeed, idx, c, z + 1, (s >> z) >> 1, left, right);
        }
    }

    function chainEnds(bytes16 pkSeed, OtsKey memory key, uint256[V] memory x, bytes calldata sig)
        internal
        pure
        returns (bytes16[] memory ends)
    {
        ends = new bytes16[](V);
        for (uint256 i; i < V; ++i) {
            bytes16 value = sigChainValue(sig, key.layer, i);
            ends[i] = chain(pkSeed, key, i, x[i], CHAIN_LEN - 1 - x[i], value);
        }
    }

    function children(uint256 index, uint256 z, bytes16 node, bytes16 sibling)
        internal
        pure
        returns (bytes16 left, bytes16 right)
    {
        if ((index >> z) & 1 == 0) return (node, sibling);
        return (sibling, node);
    }

    function layerHeight(uint256 layer) internal pure returns (uint256) {
        if (layer == 0) return BOTTOM_HEIGHT;
        if (layer == 1) return MIDDLE_HEIGHT;
        return TOP_HEIGHT;
    }

    function heightBelow(uint256 layer) internal pure returns (uint256 height) {
        for (uint256 l; l < layer; ++l) {
            height += layerHeight(l);
        }
    }

    function layerSigSize(uint256 height) internal pure returns (uint256) {
        return COUNTER_LEN + V * N + height * N;
    }

    function layerOffset(uint256 layer) internal pure returns (uint256 offset) {
        offset = N + FORS_TREES * FORS_OPENING_SIZE;
        for (uint256 l; l < layer; ++l) {
            offset += layerSigSize(layerHeight(l));
        }
    }

    function sigRandomizer(bytes calldata sig) internal pure returns (bytes16) {
        return digestAt(sig, 0);
    }

    function sigForsSecret(bytes calldata sig, uint256 c) internal pure returns (bytes16) {
        return digestAt(sig, N + c * FORS_OPENING_SIZE);
    }

    function sigForsPathNode(bytes calldata sig, uint256 c, uint256 z) internal pure returns (bytes16) {
        return digestAt(sig, N + c * FORS_OPENING_SIZE + N + z * N);
    }

    function sigCounter(bytes calldata sig, uint256 layer) internal pure returns (uint32) {
        uint256 offset = layerOffset(layer);
        return uint32(bytes4(sig[offset:offset + COUNTER_LEN]));
    }

    function sigChainValue(bytes calldata sig, uint256 layer, uint256 i) internal pure returns (bytes16) {
        return digestAt(sig, layerOffset(layer) + COUNTER_LEN + i * N);
    }

    function sigPathNode(bytes calldata sig, uint256 layer, uint256 z) internal pure returns (bytes16) {
        return digestAt(sig, layerOffset(layer) + COUNTER_LEN + V * N + z * N);
    }

    function digestAt(bytes calldata data, uint256 offset) internal pure returns (bytes16) {
        return bytes16(data[offset:offset + N]);
    }

    function flatten(bytes16[] memory values) internal pure returns (bytes memory flat) {
        for (uint256 i; i < values.length; ++i) {
            flat = bytes.concat(flat, values[i]);
        }
    }

    function bit(bytes memory data, uint256 p) internal pure returns (uint256) {
        return (uint8(data[p / 8]) >> (7 - (p % 8))) & 1;
    }

    function bigEndian(bytes memory data, uint256 start, uint256 length, uint256 bits)
        internal
        pure
        returns (uint64 value)
    {
        for (uint256 i = start; i < start + length; ++i) {
            value = (value << 8) | uint8(data[i]);
        }
        return value & uint64((1 << bits) - 1);
    }
}
