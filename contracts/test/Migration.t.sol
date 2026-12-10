// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, GUARD_STORAGE_SLOT, Safe} from "./Base.sol";
import {Safu} from "../src/Safu.sol";
import {SafuMigration} from "../src/SafuMigration.sol";
import {Safu as FrozenSafu205} from "./legacy/v2.0.5/Safu.sol";
import {SafuOwner as SafuOwner205} from "./legacy/v2.0.5/SafuOwner.sol";

contract MigrationTest is Base {
    function setUp() public {
        deployAll();
        deploy205();
    }

    function migrateData(uint256[] memory keys, uint256 threshold) internal returns (bytes memory) {
        return abi.encodeCall(SafuMigration.migrate, (publicKeys(keys), threshold));
    }

    function test_onlyDelegateCall() public {
        vm.expectRevert(bytes("Only delegatecall"));
        migration.migrate(new bytes[](1), 1);
        vm.expectRevert(bytes("Only delegatecall"));
        migration.deployOwners(new bytes[](1));
    }

    function test_createSafe_deploysOwners() public {
        Safu safe = createSafe(list(2, 0, 1), 2);
        assertOwners(address(safe), list(2, 0, 1));
        assertEq(safe.getThreshold(), 2);
        assertEq(singletonOf(address(safe)), address(singleton));
        assertEq(safe.VERSION(), "2.0.6");
    }

    function test_createSafe_requiresTheOwnersKeys() public {
        address[] memory owners = new address[](2);
        (owners[0], owners[1]) = (ownerOf(0), ownerOf(1));
        bytes[] memory swapped = publicKeys(list(1, 0));
        // setup reports a failed setup call as GS000; deployOwners reverts with "Key is not the next owner".
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafuMigration.deployOwners, (swapped)));
        bytes[] memory missing = publicKeys(list(0));
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafuMigration.deployOwners, (missing)));
    }

    /// A Safe on SafePQ 1.5.0, the first PQ singleton, migrates to Safu.
    function test_migrate_fromSafePQ150() public {
        migrateFromEarlierSafu("SafePQ150", "1.5.0");
    }

    /// A Safe on Safu 2.0.0 migrates the same way.
    function test_migrate_fromSafu200() public {
        migrateFromEarlierSafu("Safu200", "2.0.0");
    }

    /// A Safe on Safu 2.0.1 migrates the same way.
    function test_migrate_fromSafu201() public {
        migrateFromEarlierSafu("Safu201", "2.0.1");
    }

    /// A Safe on Safu 2.0.2 migrates the same way.
    function test_migrate_fromSafu202() public {
        migrateFromEarlierSafu("Safu202", "2.0.2");
    }

    /// A Safe on Safu 2.0.3 migrates the same way.
    function test_migrate_fromSafu203() public {
        migrateFromEarlierSafu("Safu203", "2.0.3");
    }

    /// A Safe on Safu 2.0.4 migrates the same way.
    function test_migrate_fromSafu204() public {
        migrateFromEarlierSafu("Safu204", "2.0.4");
    }

    /// Safu's code reporting 2.0.5 migrates the same way; the deployed Safu 2.0.5 is covered by the upgrade tests below.
    function test_migrate_fromSafu205() public {
        migrateFromEarlierSafu("Safu205", "2.0.5");
    }

    /// A 1-of-2 Safe on the singleton `name`, which reports `version`, with two guards, two module guards and a module,
    /// migrates on one owner's signature to 2-of-3 other owners: its owners are removed and can no longer sign, and
    /// its modules and guard lists are cleared.
    function migrateFromEarlierSafu(string memory name, string memory version) internal {
        address[] memory old = new address[](2);
        (old[0], old[1]) = (factory.deploy(publicKey(0)), factory.deploy(publicKey(1)));
        address safe = createProxy(deployCode(string.concat("Migration.t.sol:", name), abi.encode(factory)), old, 1, address(0), "");
        assertEq(Safe(payable(safe)).VERSION(), version);
        address[] memory guards = new address[](2);
        (guards[0], guards[1]) = (address(new CountingGuard()), address(new CountingGuard()));
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executePQ(safe, list(1), safe, 0, abi.encodeWithSignature("setModuleGuards(address[])", guards), CALL));
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));
        uint256 nonce = Safe(payable(safe)).nonce();

        assertTrue(executePQ(safe, list(1), address(migration), 0, migrateData(list(2, 3, 4), 2), DELEGATECALL));
        assertMigrated(safe, list(2, 3, 4), 2, true);
        assertEq(Safe(payable(safe)).nonce(), nonce + 1);
        assertEq(CountingGuard(guards[0]).pre(), 3);
        assertEq(CountingGuard(guards[1]).pre(), 3);

        bytes memory signatures = pqSignatures(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS026"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertTrue(executePQ(safe, list(4, 2), RECIPIENT, 1, "", CALL));
        assertEq(CountingGuard(guards[0]).pre(), 3, "guards cleared");
        assertEq(CountingGuard(guards[1]).pre(), 3, "guards cleared");
    }

    /// An ECDSA Safe (the vendored core, VERSION 1.5.0, with a guard and a module) migrates in place.
    function test_migrate_fromECDSASafe150() public {
        migrateFromECDSASafe(deployCode("src/safe/Safe.sol:Safe"));
    }

    /// The vendored core reporting 1.4.1 passes the version check the same way.
    function test_migrate_fromECDSASafe141() public {
        migrateFromECDSASafe(deployCode("Migration.t.sol:Safe141"));
    }

    /// The vendored core reporting 1.3.0 passes the version check the same way.
    function test_migrate_fromECDSASafe130() public {
        migrateFromECDSASafe(deployCode("Migration.t.sol:Safe130"));
    }

    function migrateFromECDSASafe(address legacy) internal {
        uint256[] memory ecdsa = list(0xa1, 0xa2, 0xa3);
        address[] memory eoas = new address[](3);
        for (uint256 i = 0; i < 3; ++i) eoas[i] = vm.addr(ecdsa[i]);
        address safe = createProxy(legacy, eoas, 2, address(0), "");
        assertEq(Safe(payable(safe)).VERSION(), Safe(payable(legacy)).VERSION());
        address guard = address(new CountingGuard());
        assertTrue(executeECDSA(safe, list(0xa1, 0xa2), safe, 0, abi.encodeWithSignature("setGuard(address)", guard), CALL));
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

    /// A Safe of a version outside the list, or a Safu 2.0.6 other than this deployment's, is not migrated.
    function test_migrate_rejectsUnsupportedVersions() public {
        address[] memory eoas = new address[](1);
        eoas[0] = vm.addr(0xa1);
        address safe = createProxy(deployCode("Migration.t.sol:Safe120"), eoas, 1, address(0), "");
        bytes memory data = migrateData(list(1), 1);
        bytes memory signatures = ecdsaSignatures(list(0xa1), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("Unsupported Safe version"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);

        address[] memory owners = new address[](1);
        owners[0] = ownerOf(0);
        bytes memory setupData = abi.encodeCall(SafuMigration.deployOwners, (publicKeys(list(0))));
        safe = createProxy(deployCode("src/Safu.sol:Safu", abi.encode(factory)), owners, 1, address(migration), setupData);
        assertEq(Safe(payable(safe)).VERSION(), "2.0.6");
        signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("Unsupported Safe version"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);
    }

    /// On a Safu, `migrate` edits the owners and threshold and keeps the guards and modules.
    function test_migrate_editsOwnersOfSafu() public {
        address safe = address(createSafe(list(0, 1), 1));
        CountingGuard guard = new CountingGuard();
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuard(address)", address(guard)), CALL));
        assertTrue(executePQ(safe, list(1), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));

        assertTrue(executePQ(safe, list(0), address(migration), 0, migrateData(list(3, 4, 1), 2), DELEGATECALL));
        assertMigrated(safe, list(3, 4, 1), 2, false);
        assertEq(vm.load(safe, GUARD_STORAGE_SLOT), bytes32(uint256(uint160(address(guard)))), "guard kept");
        assertTrue(Safu(payable(safe)).isModuleEnabled(RECIPIENT), "module kept");
        assertEq(guard.pre(), 2);

        bytes memory signatures = pqSignatures(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS026"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertTrue(executePQ(safe, list(4, 1), RECIPIENT, 1, "", CALL));
        assertEq(guard.pre(), 3);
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

        data = abi.encodeCall(SafuMigration.migrate, (new bytes[](0), 1));
        signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("No owners"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);
        assertEq(Safu(payable(safe)).nonce(), 0);
    }

    // ---------------------------------------------------------------- upgrade from the deployed Safu 2.0.5

    /// A 2-of-3 Safu 2.0.5 Safe (n16 owners of the 2.0.5 factory) with two guards, two module guards and a module
    /// upgrades to 2.0.6 on its owners' n16 signatures, installing the n18 keys of the same seeds. Its extras are
    /// cleared, its balance stays, the old owners can no longer sign and the new ones can. 2.0.6 keeps one guard: the
    /// second entry of 2.0.5's list stays in storage, unread.
    function test_upgrade_from205() public {
        address safe = createSafe205(list(0, 1, 2), 2);
        assertEq(Safe(payable(safe)).VERSION(), "2.0.5");
        assertEq(singletonOf(safe), SAFU_205);
        address[] memory old = Safe(payable(safe)).getOwners();
        for (uint256 i = 0; i < 3; ++i) {
            assertEq(old[i], ownerOf205(i));
            assertTrue(FACTORY_205.isSafuOwner(old[i]));
        }
        address[] memory guards = new address[](2);
        (guards[0], guards[1]) = (address(new CountingGuard()), address(new CountingGuard()));
        assertTrue(executePQ205(safe, list(0, 1), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executePQ205(safe, list(1, 2), safe, 0, abi.encodeWithSignature("setModuleGuards(address[])", guards), CALL));
        assertTrue(executePQ205(safe, list(0, 2), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));
        uint256 nonce = Safe(payable(safe)).nonce();
        bytes memory queued = pqSignatures205(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));

        assertTrue(executePQ205(safe, list(2, 0), address(migration), 0, migrateData(list(0, 1, 2), 2), DELEGATECALL));
        assertMigrated(safe, list(0, 1, 2), 2, true);
        assertEq(Safe(payable(safe)).nonce(), nonce + 1);
        assertEq(safe.balance, 10 ether);
        assertEq(Safu(payable(safe)).SAFU_OWNER_FACTORY(), address(factory));
        for (uint256 i = 0; i < 3; ++i) assertFalse(Safe(payable(safe)).isOwner(old[i]), "2.0.5 owner removed");
        assertEq(CountingGuard(guards[0]).pre(), 3);
        assertEq(CountingGuard(guards[1]).pre(), 3);

        // The 2.0.5 owners are not owners of the 2.0.6 factory.
        bytes memory signatures = pqSignatures205(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, queued);
        assertTrue(executePQ(safe, list(2, 1), RECIPIENT, 1, "", CALL));
        assertEq(CountingGuard(guards[0]).pre(), 3, "guards cleared");
        assertEq(CountingGuard(guards[1]).pre(), 3, "guards cleared");

        bytes32 stale = vm.load(safe, bytes32(uint256(GUARD_STORAGE_SLOT) + 1));
        assertEq(stale, bytes32(uint256(uint160(guards[1]))));
        CountingGuard guard = new CountingGuard();
        assertTrue(executePQ(safe, list(0, 1), safe, 0, abi.encodeWithSignature("setGuard(address)", address(guard)), CALL));
        assertTrue(executePQ(safe, list(1, 2), RECIPIENT, 1, "", CALL));
        assertEq(guard.pre(), 1);
        assertEq(CountingGuard(guards[0]).pre(), 3, "stale entry unread");
        assertEq(CountingGuard(guards[1]).pre(), 3, "stale entry unread");
    }

    /// An owner who has not registered an n18 key is left out, with a lower threshold; that key's n18 owner cannot sign.
    function test_upgrade_from205_leavesAnOwnerOut() public {
        address safe = createSafe205(list(0, 1, 2), 2);
        assertTrue(executePQ205(safe, list(0, 1), address(migration), 0, migrateData(list(0, 2), 1), DELEGATECALL));
        assertMigrated(safe, list(0, 2), 1, true);
        factory.deploy(publicKey(1));
        bytes memory signatures = pqSignatures(list(1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS026"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertTrue(executePQ(safe, list(2), RECIPIENT, 1, "", CALL));
    }

    /// The 2.0.5 (n16, 32-byte) keys cannot be installed on 2.0.6: the upgrade reverts and the Safe stays on 2.0.5.
    function test_upgrade_from205_refusesN16Keys() public {
        address safe = createSafe205(list(0, 1), 1);
        bytes[] memory keys = new bytes[](2);
        (keys[0], keys[1]) = (abi.encode(publicKey205(0)), abi.encode(publicKey205(1)));
        bytes memory data = abi.encodeCall(SafuMigration.migrate, (keys, 1));
        bytes memory signatures = pqSignatures205(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("Public key length"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);
        assertEq(singletonOf(safe), SAFU_205);
        assertEq(Safe(payable(safe)).nonce(), 0);
    }

    /// Before the upgrade the Safe takes only its 2.0.5 owners' n16 signatures; n18 signatures of the same seeds fail.
    function test_upgrade_from205_requiresTheOldOwners() public {
        address safe = createSafe205(list(0, 1), 1);
        bytes memory data = migrateData(list(0, 1), 1);
        bytes32 hash = txHash(safe, address(migration), 0, data, DELEGATECALL);
        factory.deploy(publicKey(0));
        bytes memory signatures = pqSignatures(list(0), hash);
        vm.expectRevert(bytes("GS029"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);

        // A 2.0.5 owner whose signature is an n18 one, or another seed's n16 one, is rejected.
        address owner = ownerOf205(0);
        bytes memory n18 = sign(0, keccak256(abi.encode(owner, hash)));
        bytes memory otherSeed = sign205(1, keccak256(abi.encode(owner, hash)));
        assertEq(SafuOwner205(owner).isValidSignature(hash, n18), bytes4(0xffffffff));
        assertEq(SafuOwner205(owner).isValidSignature(hash, otherSeed), bytes4(0xffffffff));
        address[] memory signers = new address[](1);
        bytes[] memory sigs = new bytes[](1);
        (signers[0], sigs[0]) = (owner, n18);
        vm.expectRevert(bytes("GS024"));
        execute(safe, address(migration), 0, data, DELEGATECALL, packContractSignatures(signers, sigs));
        assertEq(singletonOf(safe), SAFU_205);
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 1.5.0, as SafePQ, the first PQ
/// singleton, does.
contract SafePQ150 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "1.5.0";
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 2.0.0, as Safu 2.0.0 does.
contract Safu200 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.0";
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 2.0.1, as Safu 2.0.1 does.
contract Safu201 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.1";
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 2.0.2, as Safu 2.0.2 does.
contract Safu202 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.2";
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 2.0.3, as Safu 2.0.3 does.
contract Safu203 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.3";
    }
}

/// Safu 2.0.5's code (guard lists, as in every PQ singleton before 2.0.6) reporting 2.0.4, as Safu 2.0.4 does.
contract Safu204 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.4";
    }
}

/// Safu 2.0.5's code, with this suite's owner factory.
contract Safu205 is FrozenSafu205 {
    constructor(address factory) FrozenSafu205(factory) {}
}

/// The vendored Safe core reporting 1.4.1.
contract Safe141 is Safe {
    function VERSION() public pure override returns (string memory) {
        return "1.4.1";
    }
}

/// The vendored Safe core reporting 1.3.0.
contract Safe130 is Safe {
    function VERSION() public pure override returns (string memory) {
        return "1.3.0";
    }
}

/// The vendored Safe core reporting 1.2.0, a version the migration does not take.
contract Safe120 is Safe {
    function VERSION() public pure override returns (string memory) {
        return "1.2.0";
    }
}
