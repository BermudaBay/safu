// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {ILeanSphincsVerifier} from "./verifier/ILeanSphincsVerifier.sol";

/**
 * @title SafuOwner
 * @notice An ERC-1271 Safe owner holding one leanSPHINCS public key. The key signs the 36-byte message
 *         `bytes4(0) ‖ keccak256(abi.encode(owner, hash))`, so a signature is bound to this owner. No storage, never
 *         reverts.
 */
contract SafuOwner {
    address public immutable VERIFIER;
    bytes18 public immutable PK_SEED;
    bytes18 public immutable PK_ROOT;

    /**
     * @param pkSeed The public key's `PK.seed`, its first 18 bytes.
     * @param pkRoot The public key's `PK.root`, its last 18 bytes.
     */
    constructor(address verifier, bytes18 pkSeed, bytes18 pkRoot) {
        require(verifier.code.length != 0, "No verifier");
        VERIFIER = verifier;
        PK_SEED = pkSeed;
        PK_ROOT = pkRoot;
    }

    /**
     * @notice The leanSPHINCS public key `PK.seed ‖ PK.root`, 36 bytes.
     */
    function publicKey() public view returns (bytes memory) {
        return bytes.concat(PK_SEED, PK_ROOT);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        // The message bytes4(0) ‖ k in the verifier's two words: its first 32 bytes, then its last 4 at the start of m1.
        uint256 k = uint256(keccak256(abi.encode(address(this), hash)));
        (bool ok, bytes memory result) = VERIFIER.staticcall(
            abi.encodeCall(
                ILeanSphincsVerifier.verify,
                (bytes32(PK_SEED), bytes32(PK_ROOT), bytes32(k >> 32), bytes32(k << 224), signature)
            )
        );
        return ok && result.length == 32 && uint256(bytes32(result)) == 1 ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
