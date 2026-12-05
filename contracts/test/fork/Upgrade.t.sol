// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, Safe} from "../Base.sol";
import {SafuMigration} from "../../src/SafuMigration.sol";

/// Runs against a recent fork of a chain with the first safu deployment (Ethereum or Gnosis):
/// forge test --match-path test/fork/Upgrade.t.sol --fork-url <rpc>
contract UpgradeTest is Base {
    /// The first deployment: SafePQ (VERSION 1.5.0) and its SafePQMigration.
    address internal constant SAFE_PQ_150 = 0x1D87fA8a8bf165085564657F8171e66F3a7D3372;
    address internal constant MIGRATION_150 = 0x1d05671880b35a9dc84a6fC7a3eD068A3Ef7108A;

    function setUp() public {
        vm.skip(SAFE_PQ_150.code.length == 0, "SafePQ 1.5.0 not on this chain");
        deployAll();
    }

    /// A Safe created on the deployed SafePQ 1.5.0 moves to Safu 2.0.0 by migrate with its own keys and threshold.
    function test_upgradeFromDeployedSafePQ150() public {
        assertEq(Safe(payable(SAFE_PQ_150)).VERSION(), "1.5.0");
        assertTrue(address(singleton) != SAFE_PQ_150 && address(migration) != MIGRATION_150, "new deployment");
        address[] memory owners = new address[](2);
        (owners[0], owners[1]) = (ownerOf(0), ownerOf(1));
        address safe = createProxy(SAFE_PQ_150, owners, 2, MIGRATION_150, abi.encodeCall(SafuMigration.deployOwners, (publicKeys(list(0, 1)))));
        assertEq(Safe(payable(safe)).VERSION(), "1.5.0");

        bytes memory data = abi.encodeCall(SafuMigration.migrate, (publicKeys(list(0, 1)), 2));
        assertTrue(executePQ(safe, list(0, 1), address(migration), 0, data, DELEGATECALL));
        assertMigrated(safe, list(0, 1), 2, true);
        assertEq(Safe(payable(safe)).VERSION(), "2.0.0");
        assertTrue(executePQ(safe, list(1, 0), RECIPIENT, 1, "", CALL), "PQ owners still sign");
    }
}
