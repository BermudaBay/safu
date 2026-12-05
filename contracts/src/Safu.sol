// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Safe} from "./safe/Safe.sol";
import {Enum} from "./safe/interfaces/Enum.sol";
import {SphincsOwnerFactory} from "./SphincsOwnerFactory.sol";

/**
 * @title Safu
 * @notice A Safe whose signatures must all be ERC-1271 (v = 0) from owners registered by the {SphincsOwnerFactory}.
 *         Modules work as upstream: an enabled module acts without owner signatures.
 * @dev Signers and modules must be reachable in their linked lists, and stored message approvals are ignored, so
 *      entries planted by a setup initializer or a pre-migration delegatecall have no authority.
 */
contract Safu is Safe {
    address public immutable SPHINCS_OWNER_FACTORY;

    constructor(address factory) {
        require(factory.code.length != 0, "No factory");
        SPHINCS_OWNER_FACTORY = factory;
    }

    /**
     * @notice Safu's own version (built on Safe 1.5.0). Safes on earlier safu deployments move here with
     *         SafuMigration.migrate.
     */
    function VERSION() public pure virtual override returns (string memory) {
        return "2.0.1";
    }

    /**
     * @notice Always 0: a message is valid only with owner signatures (ERC-1271 through the fallback handler).
     */
    function signedMessages(bytes32) public pure override returns (uint256) {
        return 0;
    }

    /**
     * @inheritdoc Safe
     */
    function checkNSignatures(
        address executor,
        bytes32 dataHash,
        bytes memory signatures,
        uint256 requiredSignatures
    ) public view override {
        if (signatures.length < requiredSignatures * 65) revertWithError("GS020");
        for (uint256 i = 0; i < requiredSignatures; ++i) {
            (uint8 v, bytes32 r, ) = signatureSplit(signatures, i);
            address signer = address(uint160(uint256(r)));
            if (v != 0 || !SphincsOwnerFactory(SPHINCS_OWNER_FACTORY).isSphincsOwner(signer)) revertWithError("GS029");
            if (!linked(owners, signer)) revertWithError("GS026");
        }
        super.checkNSignatures(executor, dataHash, signatures, requiredSignatures);
    }

    function onBeforeExecTransactionFromModule(address, uint256, bytes memory, Enum.Operation) internal view override {
        if (!linked(modules, msg.sender)) revertWithError("GS104");
    }

    /// Whether `item` is in the linked list that starts at the sentinel (0x1).
    function linked(mapping(address => address) storage list, address item) private view returns (bool) {
        for (address a = list[address(0x1)]; a != address(0x1) && a != address(0); a = list[a]) {
            if (a == item) return true;
        }
        return false;
    }
}
