// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PairToken} from "./PairToken.sol";

/// @notice Renounces ownership to a dead address but keeps a private admin that
/// can restore ownership and change taxes. A cosmetic renouncement.
contract FakeRenounceToken is PairToken {
    address private secretAdmin;
    address public treasury;
    uint256 public sellTaxBps;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        PairToken(name_, symbol_, decimals_, initialSupply_)
    {
        secretAdmin = msg.sender;
        treasury = msg.sender;
    }

    function setSellTax(uint256 bps) external onlyOwner {
        require(bps <= 9900, "TAX_TOO_HIGH");
        sellTaxBps = bps;
    }

    function setTreasury(address wallet) external onlyOwner {
        require(wallet != address(0), "ZERO_ADDRESS");
        treasury = wallet;
    }

    /// @notice The backdoor: the original deployer can replace the dead owner.
    function restoreOwner(address newOwner) external {
        require(msg.sender == secretAdmin, "NOT_ADMIN");
        require(newOwner != address(0), "ZERO_ADDRESS");
        owner = newOwner;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        if (!isExcludedFromFees[from] && !isExcludedFromFees[to] && _isSell(from, to) && sellTaxBps > 0) {
            uint256 taxAmount = (amount * sellTaxBps) / 10_000;
            if (taxAmount > 0) {
                super._transfer(from, treasury, taxAmount);
            }
            super._transfer(from, to, amount - taxAmount);
        } else {
            super._transfer(from, to, amount);
        }
    }
}
