// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {ILeanSphincsVerifier} from "../../src/verifier/ILeanSphincsVerifier.sol";

/// @notice Executable specification of leanSPHINCS verification, leanSPHINCS:n18:h5.5.18:k16a10w16v36T340, as
/// ethereum/lean-sphincs formal/Scheme/Spec.lean (164608f) specifies it and leanVM pull request #1076 (d0eafcd)
/// crates/lean_sphincs implements it; the notices name leanVM's functions. Written for reading, not for gas: it is the
/// oracle that lean-sphincs/src/LeanSphincs.sol is checked against, input for input.
contract LeanSphincsSpec is ILeanSphincsVerifier {
    struct OtsKey {
        uint256 layer;
        uint64 tree;
        uint32 leaf;
    }

    uint256 internal constant N = 18;
    uint256 internal constant COUNTER_LEN = 4;
    uint256 internal constant W = 4;
    uint256 internal constant CHAIN_LEN = 1 << W;
    uint256 internal constant V = 36;
    uint256 internal constant TARGET_SUM = 340;
    uint256 internal constant LAYERS = 3;
    uint256 internal constant BOTTOM_HEIGHT = 5;
    uint256 internal constant MIDDLE_HEIGHT = 5;
    uint256 internal constant TOP_HEIGHT = 18;
    uint256 internal constant H = BOTTOM_HEIGHT + MIDDLE_HEIGHT + TOP_HEIGHT;
    uint256 internal constant FORS_TREES = 16;
    uint256 internal constant FORS_HEIGHT = 10;
    uint256 internal constant MD_BYTES = (FORS_TREES * FORS_HEIGHT + 7) / 8;
    uint256 internal constant TREE_INDEX_BYTES = (H - BOTTOM_HEIGHT + 7) / 8;
    uint256 internal constant LEAF_INDEX_BYTES = (BOTTOM_HEIGHT + 7) / 8;
    uint256 internal constant FORS_OPENING_SIZE = N + FORS_HEIGHT * N;
    uint256 internal constant MESSAGE_LEN = 36;
    uint256 internal constant SIG_SIZE = N + FORS_TREES * FORS_OPENING_SIZE + LAYERS * (COUNTER_LEN + V * N) + H * N;

    /// @notice hash.rs CONTEXT, the signed context.
    bytes internal constant CONTEXT = "leanSPHINCS:n18:h5.5.18:k16a10w16v36T340";

    uint8 internal constant CHAIN = 0;
    uint8 internal constant WOTS_PK = 1;
    uint8 internal constant TREE = 2;
    uint8 internal constant FORS_TREE = 3;
    uint8 internal constant FORS_ROOTS = 4;
    uint8 internal constant ENCODING = 7;

    /// @notice scheme.rs verify on the reference verifier's inputs: whether sig, of SIG_SIZE bytes, signs the message
    /// m0 ‖ m1[0..4) under PK.seed ‖ PK.root = P[0..18) ‖ root[0..18). A nonzero byte after P's or root's 18 bytes or
    /// after m1's 4 returns false, as the reference verifier does.
    function verify(bytes32 P, bytes32 root, bytes32 m0, bytes32 m1, bytes calldata sig) external pure returns (bool) {
        if (uint256(P) << (8 * N) != 0 || uint256(root) << (8 * N) != 0) return false;
        if (uint256(m1) << (8 * (MESSAGE_LEN - 32)) != 0 || sig.length != SIG_SIZE) return false;
        bytes18 pkSeed = bytes18(P);
        bytes18 pkRoot = bytes18(root);
        (uint64 idx, uint256[FORS_TREES] memory leaves) =
            digestFields(hMsg(digestAt(sig, 0), pkSeed, pkRoot, abi.encodePacked(m0, bytes4(m1))));
        bytes18 signed = forsRecover(pkSeed, idx, leaves, sig);
        for (uint256 layer; layer < LAYERS; ++layer) {
            OtsKey memory key = otsKeyOfIndex(layer, idx);
            (bool admissible, bytes18 leaf) = wotsLeaf(pkSeed, key, signed, sig);
            if (!admissible) return false;
            signed = treeFold(pkSeed, key, leaf, sig);
        }
        return signed == pkRoot;
    }

    /// @notice keccak256 adrs: FIPS 205's 22-byte compressed address, ADRSc = layer ‖ tree ‖ type ‖ keypair ‖ word2 ‖
    /// word3, big endian.
    function adrs(uint8 layer, uint64 tree, uint8 adrsType, uint32 keyPair, uint32 word2, uint32 word3)
        public
        pure
        returns (bytes22)
    {
        return bytes22(abi.encodePacked(layer, tree, adrsType, keyPair, word2, word3));
    }

    /// @notice wots.rs OtsKey::adrs: the key's address of type adrsType, its leaf the key pair, then two more words.
    function keyAdrs(OtsKey memory key, uint8 adrsType, uint32 word2, uint32 word3) public pure returns (bytes22) {
        return adrs(uint8(key.layer), key.tree, adrsType, key.leaf, word2, word3);
    }

    /// @notice keccak256 th: F, H and T_l, Trunc_n(keccak256(PK.seed ‖ ADRSc ‖ payload)).
    function th(bytes18 pkSeed, bytes22 adrsc, bytes memory payload) public pure returns (bytes18) {
        return bytes18(keccak256(abi.encodePacked(pkSeed, adrsc, payload)));
    }

    /// @notice hash.rs FRAME: pure SLH-DSA's framing of the context, 0 ‖ len(CONTEXT) ‖ CONTEXT.
    function frame() public pure returns (bytes memory) {
        return abi.encodePacked(uint8(0), uint8(CONTEXT.length), CONTEXT);
    }

    /// @notice hash.rs message_digest: keccak256(X), X = R ‖ PK.seed ‖ PK.root ‖ FRAME ‖ M, all 32 bytes, of which
    /// digestFields reads the first 24.
    function hMsg(bytes18 r, bytes18 pkSeed, bytes18 pkRoot, bytes memory message) public pure returns (bytes memory) {
        return abi.encodePacked(keccak256(abi.encodePacked(r, pkSeed, pkRoot, frame(), message)));
    }

    /// @notice scheme.rs digest_fields: the leaf of each FORS tree, a bits each from the first MD_BYTES; then the index,
    /// the bottom tree from the next three bytes modulo 2^(h - h_0) and the bottom leaf from the low h_0 bits of the
    /// byte after them.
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

    /// @notice fors.rs fors_adrs: node j at height z of FORS tree c, ADRSc(0, tree, FORS_TREE, leaf, z, c 2^(a - z) + j).
    function forsNodeAdrs(uint64 idx, uint256 c, uint256 z, uint256 j) public pure returns (bytes22) {
        return keyAdrs(otsKeyOfIndex(0, idx), FORS_TREE, uint32(z), uint32((c << (FORS_HEIGHT - z)) | j));
    }

    /// @notice fors.rs fors_leaf: leaf s of FORS tree c, Th of its secret.
    function forsLeaf(bytes18 pkSeed, uint64 idx, uint256 c, uint256 s, bytes18 secret) public pure returns (bytes18) {
        return th(pkSeed, forsNodeAdrs(idx, c, 0, s), abi.encodePacked(secret));
    }

    /// @notice fors.rs fors_node: node j at height z of FORS tree c, from its two children.
    function forsNode(bytes18 pkSeed, uint64 idx, uint256 c, uint256 z, uint256 j, bytes18 left, bytes18 right)
        public
        pure
        returns (bytes18)
    {
        return th(pkSeed, forsNodeAdrs(idx, c, z, j), abi.encodePacked(left, right));
    }

    /// @notice fors.rs fors_pk: Th over the roots of the FORS trees, the FORS public key.
    function forsKey(bytes18 pkSeed, uint64 idx, bytes18[] memory roots) public pure returns (bytes18) {
        return th(pkSeed, keyAdrs(otsKeyOfIndex(0, idx), FORS_ROOTS, 0, 0), flatten(roots));
    }

    /// @notice fors.rs fors_recover: the FORS public key that the openings in sig reach at leaves.
    function forsRecover(bytes18 pkSeed, uint64 idx, uint256[FORS_TREES] memory leaves, bytes calldata sig)
        public
        pure
        returns (bytes18)
    {
        bytes18[] memory roots = new bytes18[](FORS_TREES);
        for (uint256 c; c < FORS_TREES; ++c) {
            roots[c] = forsRoot(pkSeed, idx, c, leaves[c], sig);
        }
        return forsKey(pkSeed, idx, roots);
    }

    /// @notice wots.rs encoding then codeword: the digits of keccak256(PK.seed ‖ ADRSc_enc ‖ M ‖ BE32(counter)), the
    /// first N bytes, a codeword if they sum to TARGET_SUM.
    function encode(bytes18 pkSeed, OtsKey memory key, bytes18 message, uint32 counter)
        public
        pure
        returns (bool admissible, uint256[V] memory x)
    {
        return codeword(th(pkSeed, keyAdrs(key, ENCODING, 0, 0), abi.encodePacked(message, counter)));
    }

    /// @notice wots.rs digits and codeword: the four-bit digits, most significant first, admissible if they sum to
    /// TARGET_SUM.
    function codeword(bytes18 digest) public pure returns (bool admissible, uint256[V] memory x) {
        uint144 d = uint144(digest);
        uint256 sum;
        for (uint256 i; i < V; ++i) {
            x[i] = (d >> (W * (V - 1 - i))) & (CHAIN_LEN - 1);
            sum += x[i];
        }
        admissible = sum == TARGET_SUM;
    }

    /// @notice wots.rs chain: steps hashes up chain i from start; a step's address word3 is the position it leaves.
    function chain(bytes18 pkSeed, OtsKey memory key, uint256 i, uint256 start, uint256 steps, bytes18 value)
        public
        pure
        returns (bytes18)
    {
        for (uint256 from = start; from < start + steps; ++from) {
            value = th(pkSeed, keyAdrs(key, CHAIN, uint32(i), uint32(from)), abi.encodePacked(value));
        }
        return value;
    }

    /// @notice wots.rs wots_pk: Th over the chain ends, the Merkle leaf of a one-time key.
    function wotsLeafHash(bytes18 pkSeed, OtsKey memory key, bytes18[] memory ends) public pure returns (bytes18) {
        return th(pkSeed, keyAdrs(key, WOTS_PK, 0, 0), flatten(ends));
    }

    /// @notice wots.rs wots_leaf: the leaf that the one-time signature of key's layer in sig recovers, if admissible.
    function wotsLeaf(bytes18 pkSeed, OtsKey memory key, bytes18 message, bytes calldata sig)
        public
        pure
        returns (bool, bytes18)
    {
        (bool admissible, uint256[V] memory x) = encode(pkSeed, key, message, sigCounter(sig, key.layer));
        if (!admissible) return (false, bytes18(0));
        return (true, wotsLeafHash(pkSeed, key, chainEnds(pkSeed, key, x, sig)));
    }

    /// @notice scheme.rs tree_node: node j at height z of key's tree, from its two children, the key pair word zero.
    function treeNode(bytes18 pkSeed, OtsKey memory key, uint256 z, uint256 j, bytes18 left, bytes18 right)
        public
        pure
        returns (bytes18)
    {
        return
            th(pkSeed, adrs(uint8(key.layer), key.tree, TREE, 0, uint32(z), uint32(j)), abi.encodePacked(left, right));
    }

    /// @notice scheme.rs tree_fold: the root that key's leaf and the path of key's layer in sig reach. The top layer's
    /// path is the kept subtree's nodes, then the surrogates above them: the verifier cannot tell them apart.
    function treeFold(bytes18 pkSeed, OtsKey memory key, bytes18 leaf, bytes calldata sig)
        public
        pure
        returns (bytes18 node)
    {
        node = leaf;
        for (uint256 z; z < layerHeight(key.layer); ++z) {
            (bytes18 left, bytes18 right) = children(key.leaf, z, node, sigPathNode(sig, key.layer, z));
            node = treeNode(pkSeed, key, z + 1, (key.leaf >> z) >> 1, left, right);
        }
    }

    function forsRoot(bytes18 pkSeed, uint64 idx, uint256 c, uint256 s, bytes calldata sig)
        internal
        pure
        returns (bytes18 node)
    {
        node = forsLeaf(pkSeed, idx, c, s, sigForsSecret(sig, c));
        for (uint256 z; z < FORS_HEIGHT; ++z) {
            (bytes18 left, bytes18 right) = children(s, z, node, sigForsPathNode(sig, c, z));
            node = forsNode(pkSeed, idx, c, z + 1, (s >> z) >> 1, left, right);
        }
    }

    function chainEnds(bytes18 pkSeed, OtsKey memory key, uint256[V] memory x, bytes calldata sig)
        internal
        pure
        returns (bytes18[] memory ends)
    {
        ends = new bytes18[](V);
        for (uint256 i; i < V; ++i) {
            bytes18 value = sigChainValue(sig, key.layer, i);
            ends[i] = chain(pkSeed, key, i, x[i], CHAIN_LEN - 1 - x[i], value);
        }
    }

    function children(uint256 index, uint256 z, bytes18 node, bytes18 sibling)
        internal
        pure
        returns (bytes18 left, bytes18 right)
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

    function sigForsSecret(bytes calldata sig, uint256 c) internal pure returns (bytes18) {
        return digestAt(sig, N + c * FORS_OPENING_SIZE);
    }

    function sigForsPathNode(bytes calldata sig, uint256 c, uint256 z) internal pure returns (bytes18) {
        return digestAt(sig, N + c * FORS_OPENING_SIZE + N + z * N);
    }

    function sigCounter(bytes calldata sig, uint256 layer) internal pure returns (uint32) {
        uint256 offset = layerOffset(layer);
        return uint32(bytes4(sig[offset:offset + COUNTER_LEN]));
    }

    function sigChainValue(bytes calldata sig, uint256 layer, uint256 i) internal pure returns (bytes18) {
        return digestAt(sig, layerOffset(layer) + COUNTER_LEN + i * N);
    }

    function sigPathNode(bytes calldata sig, uint256 layer, uint256 z) internal pure returns (bytes18) {
        return digestAt(sig, layerOffset(layer) + COUNTER_LEN + V * N + z * N);
    }

    function digestAt(bytes calldata data, uint256 offset) internal pure returns (bytes18) {
        return bytes18(data[offset:offset + N]);
    }

    function flatten(bytes18[] memory values) internal pure returns (bytes memory flat) {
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
