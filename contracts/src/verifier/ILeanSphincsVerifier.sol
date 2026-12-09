// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Stateless verifier of leanSPHINCS signatures as leanVM pull request #1076 specifies them,
/// leanSPHINCS:n18:h8.8.10:k28a10:w4v72T142: 36-byte public keys and messages, 9,930-byte signatures.
interface ILeanSphincsVerifier {
    /// @notice Returns whether `sig` signs `message` under `publicKey` (PK.seed ‖ PK.root); every rejection, inputs of
    /// any other length included, returns false.
    function verify(bytes calldata publicKey, bytes calldata message, bytes calldata sig) external pure returns (bool);
}
