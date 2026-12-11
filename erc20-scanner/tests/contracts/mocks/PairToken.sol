// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {OwnedToken} from "./OwnedToken.sol";

/// @notice Owner-aware ERC-20 that knows the address of a single AMM pair.
abstract contract PairToken is OwnedToken {
    address public pair;
    mapping(address => bool) public isExcludedFromFees;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        OwnedToken(name_, symbol_, decimals_, initialSupply_)
    {}

    function setPair(address pair_) external onlyOwner {
        pair = pair_;
        // Only the owner is fee-exempt. The pair must stay taxable so sell-side
        // logic is exercised the same way a real market would exercise it.
        isExcludedFromFees[msg.sender] = true;
    }

    function setExcludedFromFees(address account, bool excluded) external onlyOwner {
        isExcludedFromFees[account] = excluded;
    }

    function _isBuy(address from, address to) internal view returns (bool) {
        return pair != address(0) && from == pair && to != pair;
    }

    function _isSell(address from, address to) internal view returns (bool) {
        return pair != address(0) && to == pair && from != pair;
    }
}
