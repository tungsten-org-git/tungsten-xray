// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PairToken} from "./PairToken.sol";

/// @notice Taxed but sellable token. The sell tax makes the pair receive less
/// than the router's nominal input, which is exactly what the standard V2 swap
/// cannot handle.
contract FeeOnTransferToken is PairToken {
    uint256 public buyTaxBps;
    uint256 public sellTaxBps;
    address public taxWallet;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        PairToken(name_, symbol_, decimals_, initialSupply_)
    {
        taxWallet = msg.sender;
        sellTaxBps = 300;
    }

    function setTaxes(uint256 buyBps, uint256 sellBps) external onlyOwner {
        require(buyBps <= 9900 && sellBps <= 9900, "TAX_TOO_HIGH");
        buyTaxBps = buyBps;
        sellTaxBps = sellBps;
    }

    function setTaxWallet(address wallet) external onlyOwner {
        require(wallet != address(0), "ZERO_ADDRESS");
        isExcludedFromFees[wallet] = true;
        taxWallet = wallet;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        uint256 taxBps;
        if (!isExcludedFromFees[from] && !isExcludedFromFees[to] && taxWallet != address(0)) {
            if (_isBuy(from, to)) {
                taxBps = buyTaxBps;
            } else if (_isSell(from, to)) {
                taxBps = sellTaxBps;
            }
        }

        if (taxBps > 0) {
            uint256 taxAmount = (amount * taxBps) / 10_000;
            if (taxAmount > 0) {
                super._transfer(from, taxWallet, taxAmount);
            }
            super._transfer(from, to, amount - taxAmount);
        } else {
            super._transfer(from, to, amount);
        }
    }
}
