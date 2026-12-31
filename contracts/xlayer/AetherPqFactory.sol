// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { AetherPqAccount } from "./AetherPqAccount.sol";

/// @title AetherPqFactory
/// @notice CREATE2 factory for AetherPqAccount. The address depends on the ML-DSA-65 public key.
contract AetherPqFactory {
    event AccountCreated(address indexed account, bytes32 indexed salt);

    function getAddress(bytes calldata publicKey, bytes32 salt) public view returns (address) {
        bytes memory initCode = abi.encodePacked(type(AetherPqAccount).creationCode, abi.encode(publicKey));
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, keccak256(initCode)));
        return address(uint160(uint256(hash)));
    }

    function createAccount(bytes calldata publicKey, bytes32 salt) external returns (address account) {
        account = getAddress(publicKey, salt);
        if (account.code.length == 0) {
            account = address(new AetherPqAccount{salt: salt}(publicKey));
            emit AccountCreated(account, salt);
        }
    }
}
