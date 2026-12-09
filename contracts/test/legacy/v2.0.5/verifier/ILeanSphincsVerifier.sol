// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Stateless verifier of leanSPHINCS signatures as leanVM b813e67 specifies them.
interface ILeanSphincsVerifier {
    /// @notice Returns whether `sig` signs `message` under `publicKey` (PK.seed ‖ PK.root); every rejection returns false.
    function verify(bytes32 publicKey, bytes32 message, bytes calldata sig) external pure returns (bool);
}
