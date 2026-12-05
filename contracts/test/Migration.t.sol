// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, Safe} from "./Base.sol";
import {Safu} from "../src/Safu.sol";
import {SafuMigration} from "../src/SafuMigration.sol";
import {SafuOwnerFactory} from "../src/SafuOwnerFactory.sol";

contract MigrationTest is Base {
    function setUp() public {
        deployAll();
    }

    function migrateData(uint256[] memory keys, uint256 threshold) internal returns (bytes memory) {
        return abi.encodeCall(SafuMigration.migrate, (publicKeys(keys), threshold));
    }

    function test_onlyDelegateCall() public {
        vm.expectRevert(bytes("Only delegatecall"));
        migration.migrate(new bytes32[](1), 1);
        vm.expectRevert(bytes("Only delegatecall"));
        migration.deployOwners(new bytes32[](1));
    }

    function test_createSafe_deploysOwners() public {
        Safu safe = createSafe(list(2, 0, 1), 2);
        assertOwners(address(safe), list(2, 0, 1));
        assertEq(safe.getThreshold(), 2);
        assertEq(singletonOf(address(safe)), address(singleton));
        assertEq(safe.VERSION(), "2.0.4");
    }

    function test_createSafe_requiresTheOwnersKeys() public {
        address[] memory owners = new address[](2);
        (owners[0], owners[1]) = (ownerOf(0), ownerOf(1));
        bytes32[] memory swapped = publicKeys(list(1, 0));
        // setup reports a failed setup call as GS000; deployOwners reverts with "Key is not the next owner".
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafuMigration.deployOwners, (swapped)));
        bytes32[] memory missing = publicKeys(list(0));
        vm.expectRevert(bytes("GS000"));
        createProxy(address(singleton), owners, 1, address(migration), abi.encodeCall(SafuMigration.deployOwners, (missing)));
    }

    /// Owners of the earlier deployments' factory, deployed up front (their Safes were set up by its own migration).
    function earlierOwners(SafuOwnerFactory earlier, uint256[] memory keys) internal returns (address[] memory owners) {
        owners = new address[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) owners[i] = earlier.deploy(publicKey(keys[i]));
    }

    /// A Safe on SafePQ 1.5.0 (the first deployment) moves to Safu with the owner change it already has: same
    /// keys and threshold, signed by its PQ owners, whose owner contracts now come from the current factory. As for
    /// any non-current singleton, modules and guards are cleared.
    function test_migrate_fromSafePQ150() public {
        SafuOwnerFactory earlier = new SafuOwnerFactory(VERIFIER);
        SafePQ150 previous = new SafePQ150(address(earlier));
        address safe = createProxy(address(previous), earlierOwners(earlier, list(0, 1, 2)), 2, address(0), "");
        assertEq(Safe(payable(safe)).VERSION(), "1.5.0");
        assertTrue(executePQ(earlier, safe, list(0, 1), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));
        uint256 nonce = Safe(payable(safe)).nonce();

        assertTrue(executePQ(earlier, safe, list(1, 2), address(migration), 0, migrateData(list(0, 1, 2), 2), DELEGATECALL));
        assertMigrated(safe, list(0, 1, 2), 2, true);
        assertEq(Safe(payable(safe)).nonce(), nonce + 1);
        assertTrue(executePQ(safe, list(0, 2), RECIPIENT, 1, "", CALL), "PQ owners still sign");
    }

    /// A Safe on Safu 2.0.0 moves to the current Safu the same way.
    function test_migrate_fromSafu200() public {
        migrateFromEarlierSafu("2.0.0");
    }

    /// A Safe on Safu 2.0.1 moves to the current Safu the same way.
    function test_migrate_fromSafu201() public {
        migrateFromEarlierSafu("2.0.1");
    }

    /// A Safe on Safu 2.0.2 moves to the current Safu the same way.
    function test_migrate_fromSafu202() public {
        migrateFromEarlierSafu("2.0.2");
    }

    /// A Safe on Safu 2.0.3 moves to the current Safu the same way.
    function test_migrate_fromSafu203() public {
        migrateFromEarlierSafu("2.0.3");
    }

    /// The earlier owners cannot sign on the current Safu, so they must not stay owners.
    function test_migrate_replacesEarlierOwners() public {
        SafuOwnerFactory earlier = new SafuOwnerFactory(VERIFIER);
        address[] memory old = earlierOwners(earlier, list(0, 1));
        address safe = createProxy(address(new Safu202(address(earlier))), old, 1, address(0), "");
        assertTrue(executePQ(earlier, safe, list(0), address(migration), 0, migrateData(list(1, 0), 2), DELEGATECALL));
        assertMigrated(safe, list(1, 0), 2, true);
        assertFalse(Safe(payable(safe)).isOwner(old[0]) || Safe(payable(safe)).isOwner(old[1]), "earlier owners removed");
        bytes memory signatures = pqSignatures(earlier, list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
    }

    function migrateFromEarlierSafu(string memory version) internal {
        SafuOwnerFactory earlier = new SafuOwnerFactory(VERIFIER);
        address safe = createProxy(address(earlierSafu(version, address(earlier))), earlierOwners(earlier, list(0, 1)), 2, address(0), "");
        assertEq(Safe(payable(safe)).VERSION(), version);

        assertTrue(executePQ(earlier, safe, list(0, 1), address(migration), 0, migrateData(list(0, 1), 2), DELEGATECALL));
        assertMigrated(safe, list(0, 1), 2, true);
        assertTrue(executePQ(safe, list(1, 0), RECIPIENT, 1, "", CALL), "PQ owners still sign");
    }

    function earlierSafu(string memory version, address earlierFactory) internal returns (Safu) {
        bytes32 v = keccak256(bytes(version));
        if (v == keccak256("2.0.0")) return new Safu200(earlierFactory);
        if (v == keccak256("2.0.1")) return new Safu201(earlierFactory);
        if (v == keccak256("2.0.2")) return new Safu202(earlierFactory);
        return new Safu203(earlierFactory);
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

    /// On a Safu, `migrate` edits the owners and threshold and keeps the guards and modules.
    function test_migrate_editsOwnersOfSafu() public {
        address safe = address(createSafe(list(0, 1), 1));
        address[] memory guards = new address[](1);
        guards[0] = address(new CountingGuard());
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executePQ(safe, list(1), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));

        assertTrue(executePQ(safe, list(0), address(migration), 0, migrateData(list(3, 4, 1), 2), DELEGATECALL));
        assertMigrated(safe, list(3, 4, 1), 2, false);
        assertEq(Safu(payable(safe)).getGuards(), guards);
        assertTrue(Safu(payable(safe)).isModuleEnabled(RECIPIENT), "module kept");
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

        data = abi.encodeCall(SafuMigration.migrate, (new bytes32[](0), 1));
        signatures = pqSignatures(list(0), txHash(safe, address(migration), 0, data, DELEGATECALL));
        vm.expectRevert(bytes("No owners"));
        execute(safe, address(migration), 0, data, DELEGATECALL, signatures);
        assertEq(Safu(payable(safe)).nonce(), 0);
    }
}

/// SafePQ, the first deployment (0x1D87fA8a8bf165085564657F8171e66F3a7D3372): Safu's code, reporting Safe's 1.5.0.
contract SafePQ150 is Safu {
    constructor(address factory) Safu(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "1.5.0";
    }
}

/// Safu 2.0.0 (0x0c7B3613fF8Db23e0dDf72f88c57D32F0aDb7446): reports 2.0.0.
contract Safu200 is Safu {
    constructor(address factory) Safu(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.0";
    }
}

/// Safu 2.0.1 (0xb1a7D2b99Bf3dfBAa15c2E754006DCb378920F95): reports 2.0.1.
contract Safu201 is Safu {
    constructor(address factory) Safu(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.1";
    }
}

/// Safu 2.0.2 (0x0cC240b9cFe118c6383c9224eC9Ba9B85dd7D77E): reports 2.0.2.
contract Safu202 is Safu {
    constructor(address factory) Safu(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.2";
    }
}

/// Safu 2.0.3 (0xd9Bf4D5C9c596a1e53D83C923ACaA4ba9e264243): reports 2.0.3.
contract Safu203 is Safu {
    constructor(address factory) Safu(factory) {}

    function VERSION() public pure override returns (string memory) {
        return "2.0.3";
    }
}
