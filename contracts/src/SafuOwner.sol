// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {ILeanSphincs} from "../lean-sphincs/src/ILeanSphincs.sol";
import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";

/**
 * @title SafuOwner
 * @notice An ERC-1271 Safe owner holding one leanSPHINCS public key. The key signs the 40-byte message
 *         `bytes8(0) ‖ keccak256(abi.encode(owner, hash))`, so a signature is bound to this owner. No storage, never
 *         reverts.
 */
contract SafuOwner {
    address public immutable VERIFIER;
    bytes20 public immutable PK_SEED;
    bytes20 public immutable PK_ROOT;

    /**
     * @param verifier ethereum/lean-sphincs' verifier, checked by its runtime codehash.
     * @param pkSeed The public key's `PK.seed`, its first 20 bytes.
     * @param pkRoot The public key's `PK.root`, its last 20 bytes.
     */
    constructor(address verifier, bytes20 pkSeed, bytes20 pkRoot) {
        LeanSphincs.requireValidVerifier(verifier);
        VERIFIER = verifier;
        PK_SEED = pkSeed;
        PK_ROOT = pkRoot;
    }

    /**
     * @notice The leanSPHINCS public key `PK.seed ‖ PK.root`, 40 bytes.
     */
    function publicKey() public view returns (bytes memory) {
        return bytes.concat(PK_SEED, PK_ROOT);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        // The message bytes8(0) ‖ k.
        bytes memory message = abi.encodePacked(bytes8(0), keccak256(abi.encode(address(this), hash)));
        (bool ok, bytes memory result) =
            VERIFIER.staticcall(abi.encodeCall(ILeanSphincs.verify, (publicKey(), message, signature)));
        return ok && result.length == 32 && uint256(bytes32(result)) == 1 ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
