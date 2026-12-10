// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {SafeStorage} from "./safe/libraries/SafeStorage.sol";
import {Safu} from "./Safu.sol";
import {SafuOwnerFactory} from "./SafuOwnerFactory.sol";

/**
 * @notice The Safe functions the migration calls on itself; Safe 1.3.0, 1.4.1, 1.5.0 and Safu share them.
 */
interface IMigratingSafe {
    function VERSION() external view returns (string memory);

    function addOwnerWithThreshold(address owner, uint256 threshold) external;

    function removeOwner(address prevOwner, address owner, uint256 threshold) external;

    function changeThreshold(uint256 threshold) external;

    function disableModule(address prevModule, address module) external;

    function setFallbackHandler(address handler) external;
}

/**
 * @title SafuMigration
 * @notice DELEGATECALL-only. `migrate` switches a Safe 1.3.0 / 1.4.1 / 1.5.0 or Safu 2.0.0 to 2.0.5 proxy (L1 or L2
 *         singleton) in place to Safu, or edits the owners of a Safu. `deployOwners` is the `setup` hook of new Safu Safes.
 * @dev Only for the standard proxy that keeps the singleton in slot 0. Owner, module and handler changes are self-calls
 *      (`msg.sender == address(this)`), so they run the current singleton's checks and emit its events.
 */
contract SafuMigration is SafeStorage {
    address internal constant SENTINEL = address(0x1);
    // keccak256("guard_manager.guard.address") and keccak256("module_manager.module_guard.address"), as in Safe.
    bytes32 internal constant GUARD_STORAGE_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;
    bytes32 internal constant MODULE_GUARD_STORAGE_SLOT = 0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947;

    address public immutable SELF;
    address public immutable SAFU;
    address public immutable FACTORY;
    address public immutable FALLBACK_HANDLER;

    event ChangedMasterCopy(address singleton);

    modifier onlyDelegateCall() {
        require(address(this) != SELF, "Only delegatecall");
        _;
    }

    constructor(address safu, address factory, address fallbackHandler) {
        SELF = address(this);
        SAFU = safu;
        FACTORY = factory;
        FALLBACK_HANDLER = fallbackHandler;
    }

    /**
     * @notice Makes the owners of `publicKeys` the only owners, sets `threshold` and sets the fallback handler. On a
     *         non-PQ Safe it also disables all modules, clears the guards and switches the singleton to Safu.
     * @param publicKeys The owners' 36-byte public keys, in the order `getOwners()` lists the added owners.
     */
    function migrate(bytes[] calldata publicKeys, uint256 threshold) external onlyDelegateCall {
        IMigratingSafe safe = IMigratingSafe(address(this));
        bool isPQ = singleton == SAFU;
        if (!isPQ) {
            bytes32 version = keccak256(bytes(safe.VERSION()));
            require(
                version == keccak256("1.3.0") || version == keccak256("1.4.1") || version == keccak256("1.5.0")
                    || version == keccak256("2.0.0") || version == keccak256("2.0.1") || version == keccak256("2.0.2")
                    || version == keccak256("2.0.3") || version == keccak256("2.0.4") || version == keccak256("2.0.5"),
                "Unsupported Safe version"
            );
        }
        require(publicKeys.length != 0, "No owners");

        address[] memory newOwners = new address[](publicKeys.length);
        for (uint256 i = 0; i < publicKeys.length; ++i) {
            newOwners[i] = SafuOwnerFactory(FACTORY).deploy(publicKeys[i]);
        }
        // Owners are added at the head of the list, so adding in reverse keeps the key order.
        for (uint256 i = newOwners.length; i > 0; --i) {
            if (owners[newOwners[i - 1]] == address(0)) safe.addOwnerWithThreshold(newOwners[i - 1], 1);
        }
        address prev = SENTINEL;
        for (address owner = owners[SENTINEL]; owner != SENTINEL; owner = owners[prev]) {
            if (contains(newOwners, owner)) prev = owner;
            else safe.removeOwner(prev, owner, 1);
        }
        require(ownerCount == newOwners.length, "Duplicate key");
        safe.changeThreshold(threshold);
        safe.setFallbackHandler(FALLBACK_HANDLER);

        if (!isPQ) {
            // Modules and guards are ECDSA-era authority; PQ owners can enable or set new ones.
            for (address module = modules[SENTINEL]; module != SENTINEL && module != address(0); module = modules[SENTINEL]) {
                safe.disableModule(SENTINEL, module);
            }
            assembly ("memory-safe") {
                sstore(GUARD_STORAGE_SLOT, 0)
                sstore(MODULE_GUARD_STORAGE_SLOT, 0)
            }
            singleton = SAFU;
            emit ChangedMasterCopy(SAFU);
            // Reverts unless the proxy delegates to the singleton in slot 0.
            require(Safu(payable(address(this))).SAFU_OWNER_FACTORY() == FACTORY, "Singleton not switched");
        }
    }

    /**
     * @notice Deploys the owners of `publicKeys`, which must be exactly this Safe's owners, in order.
     */
    function deployOwners(bytes[] calldata publicKeys) external onlyDelegateCall {
        address owner = owners[SENTINEL];
        for (uint256 i = 0; i < publicKeys.length; ++i) {
            require(SafuOwnerFactory(FACTORY).deploy(publicKeys[i]) == owner, "Key is not the next owner");
            owner = owners[owner];
        }
        require(owner == SENTINEL, "Owner without key");
    }

    function contains(address[] memory list, address item) private pure returns (bool) {
        for (uint256 i = 0; i < list.length; ++i) {
            if (list[i] == item) return true;
        }
        return false;
    }
}
