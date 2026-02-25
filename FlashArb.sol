// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";

// ─── Aave V3 Flash Loan Interfaces ───────────────────────────────────────────
interface IPool {
    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16 referralCode
    ) external;
}

interface IFlashLoanSimpleReceiver {
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external returns (bool);
}

// ─── Uniswap V3 Interface ─────────────────────────────────────────────────────
interface ISwapRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        returns (uint256 amountOut);
}

// ─── Aerodrome / Velodrome Interface ─────────────────────────────────────────
interface IAerodromeRouter {
    struct Route {
        address from;
        address to;
        bool stable;
        address factory;
    }

    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        Route[] calldata routes,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

// ─── Swap Leg Definition ──────────────────────────────────────────────────────
enum DexType {
    UniswapV3,
    Aerodrome
}

struct SwapLeg {
    DexType dexType;
    address router;
    address tokenIn;
    address tokenOut;
    uint24 fee;          // Only used for Uniswap V3
    bool stable;         // Only used for Aerodrome
    address factory;     // Only used for Aerodrome
    uint256 amountOutMin;
}

// ─── Main Contract ─────────────────────────────────────────────────────────────
/**
 * @title FlashArb
 * @notice Triangular arbitrage contract using Aave V3 flash loans on Base.
 *         Executes 3-leg token swaps atomically. Reverts if profit < minProfit.
 * @dev Only the owner can trigger arbitrage. All profits stay in contract
 *      until owner withdraws.
 */
contract FlashArb is IFlashLoanSimpleReceiver, Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ── State ──────────────────────────────────────────────────────────────────
    IPool public immutable aavePool;
    uint256 public totalProfits;

    // Aave V3 on Base
    // https://docs.aave.com/developers/deployed-contracts/v3-mainnet/base
    address public constant AAVE_POOL_BASE = 0xA238Dd80C259a72e81d7e4664a9801593F98d1c5;

    // ── Events ─────────────────────────────────────────────────────────────────
    event ArbExecuted(
        address indexed startToken,
        uint256 loanAmount,
        uint256 profit,
        uint256 timestamp
    );
    event Withdrawn(address indexed token, uint256 amount);

    // ── Errors ─────────────────────────────────────────────────────────────────
    error InsufficientProfit(uint256 expected, uint256 actual);
    error InvalidLegsLength();
    error UnauthorizedFlashLoan();

    // ── Constructor ────────────────────────────────────────────────────────────
    constructor() Ownable(msg.sender) {
        aavePool = IPool(AAVE_POOL_BASE);
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  EXTERNAL — Owner Entry Point
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Initiates a triangular arbitrage via Aave flash loan.
     * @param legs        Exactly 3 swap legs describing the triangle route.
     * @param loanAmount  Amount of startToken to borrow from Aave.
     * @param minProfit   Minimum profit in startToken units. Reverts if not met.
     */
    function executeArb(
        SwapLeg[] calldata legs,
        uint256 loanAmount,
        uint256 minProfit
    ) external onlyOwner nonReentrant {
        if (legs.length != 3) revert InvalidLegsLength();

        bytes memory params = abi.encode(legs, minProfit);

        // Request flash loan. Aave will call executeOperation() on this contract.
        aavePool.flashLoanSimple(
            address(this),   // receiver
            legs[0].tokenIn, // asset to borrow
            loanAmount,
            params,
            0                // referral code
        );
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  AAVE CALLBACK
    // ─────────────────────────────────────────────────────────────────────────

    /**
     * @notice Called by Aave after flash loan is sent to this contract.
     *         Executes all 3 swaps, then repays loan + premium.
     */
    function executeOperation(
        address asset,
        uint256 amount,
        uint256 premium,
        address initiator,
        bytes calldata params
    ) external override returns (bool) {
        // Security: only Aave pool can call this, and only via our own executeArb
        if (msg.sender != address(aavePool)) revert UnauthorizedFlashLoan();
        if (initiator != address(this)) revert UnauthorizedFlashLoan();

        (SwapLeg[] memory legs, uint256 minProfit) = abi.decode(params, (SwapLeg[], uint256));

        uint256 repayAmount = amount + premium;
        uint256 currentAmount = amount;

        // ── Execute 3 swaps sequentially ──────────────────────────────────────
        for (uint256 i = 0; i < 3; i++) {
            currentAmount = _executeSwap(legs[i], currentAmount);
        }

        // ── Profit check ───────────────────────────────────────────────────────
        if (currentAmount < repayAmount + minProfit) {
            revert InsufficientProfit(repayAmount + minProfit, currentAmount);
        }

        uint256 profit = currentAmount - repayAmount;
        totalProfits += profit;

        // ── Repay Aave ─────────────────────────────────────────────────────────
        IERC20(asset).safeIncreaseAllowance(address(aavePool), repayAmount);

        emit ArbExecuted(asset, amount, profit, block.timestamp);
        return true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  INTERNAL — Swap Execution
    // ─────────────────────────────────────────────────────────────────────────

    function _executeSwap(SwapLeg memory leg, uint256 amountIn)
        internal
        returns (uint256 amountOut)
    {
        IERC20(leg.tokenIn).safeIncreaseAllowance(leg.router, amountIn);

        if (leg.dexType == DexType.UniswapV3) {
            amountOut = _swapUniswapV3(leg, amountIn);
        } else {
            amountOut = _swapAerodrome(leg, amountIn);
        }
    }

    function _swapUniswapV3(SwapLeg memory leg, uint256 amountIn)
        internal
        returns (uint256)
    {
        return ISwapRouter(leg.router).exactInputSingle(
            ISwapRouter.ExactInputSingleParams({
                tokenIn: leg.tokenIn,
                tokenOut: leg.tokenOut,
                fee: leg.fee,
                recipient: address(this),
                deadline: block.timestamp,
                amountIn: amountIn,
                amountOutMinimum: leg.amountOutMin,
                sqrtPriceLimitX96: 0
            })
        );
    }

    function _swapAerodrome(SwapLeg memory leg, uint256 amountIn)
        internal
        returns (uint256)
    {
        IAerodromeRouter.Route[] memory routes = new IAerodromeRouter.Route[](1);
        routes[0] = IAerodromeRouter.Route({
            from: leg.tokenIn,
            to: leg.tokenOut,
            stable: leg.stable,
            factory: leg.factory
        });

        uint256[] memory amounts = IAerodromeRouter(leg.router).swapExactTokensForTokens(
            amountIn,
            leg.amountOutMin,
            routes,
            address(this),
            block.timestamp
        );

        return amounts[amounts.length - 1];
    }

    // ─────────────────────────────────────────────────────────────────────────
    //  OWNER — Withdraw Profits
    // ─────────────────────────────────────────────────────────────────────────

    function withdraw(address token, uint256 amount) external onlyOwner {
        IERC20(token).safeTransfer(owner(), amount);
        emit Withdrawn(token, amount);
    }

    function withdrawAll(address token) external onlyOwner {
        uint256 bal = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransfer(owner(), bal);
        emit Withdrawn(token, bal);
    }

    /// @notice Rescue ETH accidentally sent to contract
    function rescueETH() external onlyOwner {
        payable(owner()).transfer(address(this).balance);
    }

    receive() external payable {}
}
