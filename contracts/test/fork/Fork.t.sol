// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, Safe} from "../Base.sol";
import {SafeProxyFactory} from "../../src/safe/proxies/SafeProxyFactory.sol";
import {SafePQMigration} from "../../src/SafePQMigration.sol";

/// Runs against a mainnet fork: forge test --match-path 'test/fork/*' --fork-url <rpc> --fork-block-number 26556793
contract ForkTest is Base {
    /// Checks every official Safe v1.5.0 deployment listed in deployments.json, deploys the 4 safu payloads exactly
    /// as scripts/deploy.sh does, and checks all codehashes.
    function setUp() public {
        vm.skip(block.chainid != 1, "mainnet fork only");
        assertEq(VERIFIER.code.length, 0, "verifier not yet on mainnet");
        string memory json = vm.readFile("deployments.json");
        address[] memory deployed = new address[](4);
        uint256 n;
        uint256 i;
        for (; vm.keyExistsJson(json, string.concat("$[", vm.toString(i), "]")); ++i) {
            string memory key = string.concat("$[", vm.toString(i), "]");
            string memory name = vm.parseJsonString(json, string.concat(key, ".name"));
            address addr = vm.parseJsonAddress(json, string.concat(key, ".address"));
            if (vm.parseJsonBool(json, string.concat(key, ".official"))) {
                assertEq(addr, officialAddress(name), name);
            } else {
                assertEq(vm.parseJsonAddress(json, string.concat(key, ".to")), ARACHNID);
                (bool ok, ) = ARACHNID.call(vm.parseJsonBytes(json, string.concat(key, ".data")));
                assertTrue(ok, name);
                deployed[n++] = addr;
            }
            assertEq(addr.codehash, vm.parseJsonBytes32(json, string.concat(key, ".codehash")), name);
        }
        assertEq(i, 11);
        assertEq(n, 4);
        assertEq(deployed[0], VERIFIER);
        assertEq(deployAll(), deployed);
    }

    function officialAddress(string memory name) internal pure returns (address) {
        bytes32 h = keccak256(bytes(name));
        if (h == keccak256("SafeProxyFactory")) return SAFE_PROXY_FACTORY;
        if (h == keccak256("CompatibilityFallbackHandler")) return COMPATIBILITY_FALLBACK_HANDLER;
        if (h == keccak256("MultiSend")) return MULTI_SEND;
        if (h == keccak256("MultiSendCallOnly")) return MULTI_SEND_CALL_ONLY;
        if (h == keccak256("CreateCall")) return CREATE_CALL;
        if (h == keccak256("SignMessageLib")) return SIGN_MESSAGE_LIB;
        if (h == keccak256("SimulateTxAccessor")) return SIMULATE_TX_ACCESSOR;
        revert(string.concat("not an official Safe deployment: ", name));
    }

    function test_canonicalDeployment() public view {
        assertEq(VERIFIER.codehash, 0xa3bd4de40548d50e79e4e62c9301f3edb5a2d3dbc876b881d8bea96532b82406);
        assertEq(migration.FALLBACK_HANDLER(), COMPATIBILITY_FALLBACK_HANDLER);
        assertEq(address(proxyFactory), SAFE_PROXY_FACTORY);
        // The SDK predicts SafePQ proxy addresses from this creation code (sdk/src/deployments.ts).
        assertEq(keccak256(proxyFactory.proxyCreationCode()), 0x941b3e88811b2f33b8e26783c7407d2e978404581a21c9f07abf2cad9cb87e12);
    }

    function test_gas_2of3() public {
        measureTransfer("2-of-3 (mainnet fork)", address(createSafe(list(0, 1, 2), 2)), list(0, 2));
    }

    function test_gas_3of5() public {
        measureTransfer("3-of-5 (mainnet fork)", address(createSafe(list(0, 1, 2, 3, 4), 3)), list(0, 3, 4));
    }

    function test_migrate_v130() public {
        migrateFrom(0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552, 0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2, false);
    }

    function test_migrate_v130L2() public {
        migrateFrom(0x3E5c63644E683549055b9Be8653de26E0B4CD36E, 0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2, false);
    }

    function test_migrate_v141() public {
        migrateFrom(0x41675C099F32341bf84BFc5382aF534df5C7461a, 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67, false);
    }

    function test_migrate_v141L2() public {
        migrateFrom(0x29fcB43b46531BcA003ddC8FCB67FFE91900C762, 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67, false);
    }

    function test_migrate_v150() public {
        migrateFrom(0xFf51A5898e281Db6DfC7855790607438dF2ca44b, 0x14F2982D601c9458F93bd70B218933A6f8165e7b, true);
    }

    function test_migrate_v150L2() public {
        migrateFrom(0xEdd160fEBBD92E350D4D398fb636302fccd67C7e, 0x14F2982D601c9458F93bd70B218933A6f8165e7b, true);
    }

    /// Creates a Safe from a mainnet singleton and proxy factory with 3 ECDSA owners, a guard and modules, then migrates it.
    function migrateFrom(address legacy, address legacyFactory, bool hasModuleGuard) internal {
        uint256[] memory ecdsa = list(0xa1, 0xa2, 0xa3);
        address[] memory eoas = new address[](3);
        for (uint256 i = 0; i < 3; ++i) eoas[i] = vm.addr(ecdsa[i]);
        bytes memory init = abi.encodeCall(Safe.setup, (eoas, 2, address(0), "", address(0), address(0), 0, payable(0)));
        address safe = address(SafeProxyFactory(legacyFactory).createProxyWithNonce(legacy, init, saltNonce++));
        vm.deal(safe, 3 ether);
        uint256[] memory signers = list(0xa1, 0xa3);
        address guard = address(new CountingGuard());
        assertTrue(executeECDSA(safe, signers, safe, 0, abi.encodeWithSignature("setGuard(address)", guard), CALL));
        assertTrue(executeECDSA(safe, signers, safe, 0, abi.encodeWithSignature("enableModule(address)", RECIPIENT), CALL));
        assertTrue(executeECDSA(safe, signers, safe, 0, abi.encodeWithSignature("enableModule(address)", submitter), CALL));
        if (hasModuleGuard) {
            assertTrue(executeECDSA(safe, signers, safe, 0, abi.encodeWithSignature("setModuleGuard(address)", guard), CALL));
        }
        assertEq(Safe(payable(safe)).VERSION(), Safe(payable(legacy)).VERSION());
        uint256 nonce = Safe(payable(safe)).nonce();

        bytes memory data = abi.encodeCall(SafePQMigration.migrate, (publicKeys(list(0, 1, 2)), 2));
        assertTrue(executeECDSA(safe, signers, address(migration), 0, data, DELEGATECALL));

        assertMigrated(safe, list(0, 1, 2), 2, true);
        assertEq(Safe(payable(safe)).nonce(), nonce + 1, "nonce");
        assertEq(safe.balance, 3 ether, "balance");
        // The old guard checked the module transactions and the migration, and no transaction after it.
        uint256 checks = hasModuleGuard ? 4 : 3;
        assertEq(CountingGuard(guard).pre(), checks);
        assertTrue(executePQ(safe, list(2, 0), RECIPIENT, 1, "", CALL));
        assertEq(CountingGuard(guard).pre(), checks, "guard cleared");
    }
}
