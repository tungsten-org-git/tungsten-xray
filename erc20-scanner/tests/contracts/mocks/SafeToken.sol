// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {MockERC20} from "./MockERC20.sol";

/// @notice Fixed-supply ERC-20 with no owner, fees, blacklist or mint function.
/// Used as the false-positive baseline.
contract SafeToken is MockERC20 {
    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        MockERC20(name_, symbol_, decimals_, initialSupply_)
    {}
}
