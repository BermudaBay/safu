// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, Safe} from "../Base.sol";
import {SafuMigration} from "../../src/SafuMigration.sol";

/// Runs against a recent fork of a chain with the Safu 2.0.5 deployment (Ethereum or Gnosis):
/// forge test --match-path test/fork/Upgrade.t.sol --fork-url <rpc>
contract UpgradeTest is Base {
    /// The deployed 2.0.5 contracts must match the payloads of test/fixtures/deployments-2.0.5.json.
    function setUp() public {
        vm.skip(SAFU_205.code.length == 0, "Safu 2.0.5 not on this chain");
        deployAll();
        deploy205();
    }

    /// A 2-of-3 Safe created on the deployed Safu 2.0.5, with a guard and a module, moves to 2.0.6 by `migrate`
    /// signed by its n16 owners, with the n18 keys of the same seeds: its extras are cleared and the new owners sign.
    function test_upgradeFromDeployedSafu205() public {
        assertEq(Safe(payable(SAFU_205)).VERSION(), "2.0.5");
        assertTrue(address(singleton) != SAFU_205 && address(migration) != MIGRATION_205, "new deployment");
        assertTrue(address(factory) != address(FACTORY_205) && verifier != VERIFIER_205, "new factory and verifier");
        address safe = createSafe205(list(0, 1, 2), 2);
        assertEq(Safe(payable(safe)).VERSION(), "2.0.5");
        address[] memory guards = new address[](1);
        guards[0] = address(new CountingGuard());
        assertTrue(executePQ205(safe, list(0, 1), safe, 0, abi.encodeWithSignature("setGuards(address[])", guards), CALL));
        assertTrue(executePQ205(safe, list(1, 2), safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));

        bytes memory data = abi.encodeCall(SafuMigration.migrate, (publicKeys(list(0, 1, 2)), 2));
        assertTrue(executePQ205(safe, list(0, 2), address(migration), 0, data, DELEGATECALL));
        assertMigrated(safe, list(0, 1, 2), 2, true);
        assertEq(CountingGuard(guards[0]).pre(), 2);
        assertTrue(executePQ(safe, list(1, 0), RECIPIENT, 1, "", CALL), "n18 owners sign");
        assertEq(CountingGuard(guards[0]).pre(), 2, "guard cleared");
    }
}
