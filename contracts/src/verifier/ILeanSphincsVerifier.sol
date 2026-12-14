// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Stateless verifier of leanSPHINCS signatures, leanSPHINCS:160-v1 (40-byte public keys and messages,
/// 6,772-byte signatures): the interface of ethereum/lean-sphincs' reference verifier,
/// lean-sphincs/src/LeanSphincs.sol.
interface ILeanSphincsVerifier {
    /// @notice Returns whether `sig` signs the 40-byte message `m0 ‖ m1[0..8)` under the public key `P ‖ root`
    /// (PK.seed ‖ PK.root, 20 bytes each). P and root sit at the start of their words and m1's 8 bytes at the start
    /// of its word; a nonzero byte after any of them, or a signature of any other length, returns false.
    function verify(bytes32 P, bytes32 root, bytes32 m0, bytes32 m1, bytes calldata sig) external pure returns (bool);
}
