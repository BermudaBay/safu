// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {SphincsOwner} from "./SphincsOwner.sol";

/**
 * @title SphincsOwnerFactory
 * @notice Deploys one {SphincsOwner} per public key (CREATE2, salt 0) and registers only owners it deployed itself.
 */
contract SphincsOwnerFactory {
    address public immutable VERIFIER;

    mapping(address => bool) public isSphincsOwner;

    event OwnerDeployed(address indexed owner, bytes32 publicKey);

    constructor(address verifier) {
        require(verifier.code.length != 0, "No verifier");
        VERIFIER = verifier;
    }

    /**
     * @notice The owner address of `publicKey`, deployed or not.
     */
    function ownerOf(bytes32 publicKey) public view returns (address) {
        bytes32 initCodeHash = keccak256(abi.encodePacked(type(SphincsOwner).creationCode, abi.encode(VERIFIER, publicKey)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), initCodeHash)))));
    }

    /**
     * @notice Deploys and registers the owner of `publicKey`. Idempotent: returns the owner if it already exists.
     */
    function deploy(bytes32 publicKey) external returns (address owner) {
        owner = ownerOf(publicKey);
        if (isSphincsOwner[owner]) return owner;
        new SphincsOwner{salt: 0}(VERIFIER, publicKey);
        isSphincsOwner[owner] = true;
        emit OwnerDeployed(owner, publicKey);
    }
}
