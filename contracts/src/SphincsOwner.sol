// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {ILeanSphincsLayered} from "./verifier/ILeanSphincsLayered.sol";

/**
 * @title SphincsOwner
 * @notice An ERC-1271 Safe owner holding one leanSPHINCS public key. The key signs
 *         `keccak256(abi.encode(owner, hash))`, so a signature is bound to this owner. No storage, never reverts.
 */
contract SphincsOwner {
    address public immutable VERIFIER;
    bytes32 public immutable PK_SEED;
    bytes32 public immutable PK_ROOT;

    /**
     * @param publicKey The leanSPHINCS public key `root ‖ P` (16 bytes each).
     */
    constructor(address verifier, bytes32 publicKey) {
        require(verifier.code.length != 0, "No verifier");
        VERIFIER = verifier;
        PK_ROOT = bytes32(bytes16(publicKey));
        PK_SEED = publicKey << 128;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (bool ok, bytes memory result) = VERIFIER.staticcall(
            abi.encodeCall(ILeanSphincsLayered.verify, (PK_SEED, PK_ROOT, keccak256(abi.encode(address(this), hash)), signature))
        );
        return ok && result.length == 32 && uint256(bytes32(result)) == 1 ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
