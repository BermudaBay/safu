// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";
import {SafuOwner} from "./SafuOwner.sol";

/**
 * @title SafuOwnerFactory
 * @notice Deploys one {SafuOwner} per public key (CREATE2, salt 0) and registers only owners it deployed itself.
 */
contract SafuOwnerFactory {
    /// @notice The bytes of a public key, `PK.seed ‖ PK.root`.
    uint256 public constant PUBLIC_KEY_LENGTH = 40;

    address public immutable VERIFIER;

    mapping(address => bool) public isSafuOwner;

    event OwnerDeployed(address indexed owner, bytes publicKey);

    constructor(address verifier) {
        LeanSphincs.requireValidVerifier(verifier);
        VERIFIER = verifier;
    }

    /**
     * @notice The owner address of `publicKey`, deployed or not. Reverts unless the key is 40 bytes.
     */
    function ownerOf(bytes calldata publicKey) public view returns (address) {
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(SafuOwner).creationCode, constructorArgs(publicKey)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), initCodeHash)))));
    }

    /**
     * @notice Deploys and registers the owner of `publicKey`. Idempotent: returns the owner if it already exists.
     *         Reverts unless the key is 40 bytes.
     */
    function deploy(bytes calldata publicKey) external returns (address owner) {
        owner = ownerOf(publicKey);
        if (isSafuOwner[owner]) return owner;
        new SafuOwner{salt: 0}(VERIFIER, bytes20(publicKey[:20]), bytes20(publicKey[20:]));
        isSafuOwner[owner] = true;
        emit OwnerDeployed(owner, publicKey);
    }

    function constructorArgs(bytes calldata publicKey) private view returns (bytes memory) {
        require(publicKey.length == PUBLIC_KEY_LENGTH, "Public key length");
        return abi.encode(VERIFIER, bytes20(publicKey[:20]), bytes20(publicKey[20:]));
    }
}
