// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SafeToken} from "./SafeToken.sol";

/// @notice Fixed-supply token whose approve() reports success but sets no
/// allowance while blocked. Paused or allowlisted tokens sometimes do this.
contract ApproveBlockToken is SafeToken {
    bool public approveBlocked = true;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        SafeToken(name_, symbol_, decimals_, initialSupply_)
    {}

    function setApproveBlocked(bool blocked) external {
        approveBlocked = blocked;
    }

    function approve(address spender, uint256 amount) public override returns (bool) {
        if (approveBlocked) {
            return true;
        }
        return super.approve(spender, amount);
    }
}
