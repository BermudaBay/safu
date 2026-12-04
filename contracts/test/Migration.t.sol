// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, Safe} from "./Base.sol";
import {SafePQ} from "../src/SafePQ.sol";
import {SafePQMigration} from "../src/SafePQMigration.sol";

contract MigrationTest is Base {
    function setUp() public {
        deployAll();
    }

    function migrateData(uint256[] memory keys, uint256 threshold) internal returns (bytes memory) {
        return abi.encodeCall(SafePQMigration.migrate, (publicKeys(keys), threshold));
    }

    function test_onlyDelegateCall() public {
        vm.expectRevert(bytes("Only delegatecall"));
        migration.migrate(new bytes32[](1), 1);
        vm.expectRevert(bytes("Only delegatecall"));
        migration.deployOwners(new bytes32[](1));
    }

    function test_createSafe_deploysOwners() public {
        SafePQ safe = createSafe(list(2, 0, 1), 2);
        assertOwners(address(safe), list(2, 0, 1));
        assertEq(safe.getThreshold(), 2);
        assertEq(singletonOf(address(safe)), address(singleton));
    }

    function test_createSafe_requiresTheOwnersKeys() public {
        address[] memory owners = new address[](2);
        (owners[0], owners[1]) = (ownerOf(0), ownerOf(1));
        bytes32[] memory swapped = publicKeys(list(1, 0));
        // setup reports a failed setup call as GS000; deployOwners reverts with "Key is not the next owner".
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafePQMigration.deployOwners, (swapped)));
        bytes32[] memory missing = publicKeys(list(0));
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafePQMigration.deployOwners, (missing)));
    }

    /// An ECDSA Safe (the vendored core, VERSION 1.5.0, with two guards and a module) migrates in place.
    function test_migrate_fromECDSASafe() public {
        uint256[] memory ecdsa = list(0xa1, 0xa2, 0xa3);
        address[] memory eoas = new address[](3);
        for (uint256 i = 0; i < 3; ++i) eoas[i] = vm.addr(ecdsa[i]);
        address safe = createProxy(address(new Safe()), eoas, 2, address(0), "");
        address[] memory guards = new address[](2);
        (guards[0], guards[1]) = (address(new CountingGuard()), address(new CountingGuard()));
        assertTrue(executeECDSA(safe, list(0xa1, 0xa2), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executeECDSA(safe, list(0xa1, 0xa2), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));
        uint256 nonce = Safe(payable(safe)).nonce();
        bytes memory queued = ecdsaSignatures(list(0xa1, 0xa2), Safe(payable(safe)).getTransactionHash(RECIPIENT, 1, "", CALL, 0, 0, 0, address(0), address(0), nonce + 1));

        assertTrue(Safe(payable(safe)).isModuleEnabled(RECIPIENT));
        assertTrue(executeECDSA(safe, list(0xa1, 0xa3), address(migration), 0, migrateData(list(0, 1, 2), 2), DELEGATECALL));
        assertMigrated(safe, list(0, 1, 2), 2, true);
        assertFalse(Safe(payable(safe)).isModuleEnabled(RECIPIENT), "legacy module cleared");
        assertEq(Safe(payable(safe)).nonce(), nonce + 1);
        assertEq(safe.balance, 10 ether);

        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, queued);
        assertTrue(executePQ(safe, list(1, 2), RECIPIENT, 1, "", CALL));
    }

    /// On a SafePQ, `migrate` edits the owners and threshold and keeps the guards and modules.
    function test_migrate_editsOwnersOfSafePQ() public {
        address safe = address(createSafe(list(0, 1), 1));
        address[] memory guards = new address[](1);
        guards[0] = address(new CountingGuard());
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executePQ(safe, list(1), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));

        assertTrue(executePQ(safe, list(0), address(migration), 0, migrateData(list(3, 4, 1), 2), DELEGATECALL));
        assertMigrated(safe, list(3, 4, 1), 2, false);
        assertEq(SafePQ(payable(safe)).getGuards(), guards);
        assertTrue(SafePQ(payable(safe)).isModuleEnabled(RECIPIENT), "module kept");
        assertEq(CountingGuard(guards[0]).pre(), 2);

        bytes memory signatures = pqSignatures(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS026"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertTrue(executePQ(safe, list(4, 1), RECIPIENT, 1, "", CALL));
        assertEq(CountingGuard(guards[0]).pre(), 3);
    }

    function test_migrate_rejectsBadInput() public {
        address safe = address(createSafe(list(0), 1));
        bytes memory data = migrateData(list(1, 1), 1);
        bytes memory signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("Duplicate key"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);

        data = migrateData(list(1, 2), 3);
        signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("GS201"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);

        data = abi.encodeCall(SafePQMigration.migrate, (new bytes32[](0), 1));
        signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("No owners"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);
        assertEq(SafePQ(payable(safe)).nonce(), 0);
    }
}
