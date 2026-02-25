// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../contracts/FlashArb.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/**
 * @notice Fork tests against Base mainnet.
 *         Run with: forge test --fork-url $BASE_RPC_URL -vvv
 */
contract FlashArbTest is Test {
    // ── Base Mainnet Addresses ─────────────────────────────────────────────
    address constant WETH   = 0x4200000000000000000000000000000000000006;
    address constant USDC   = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant DAI    = 0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb;

    // Uniswap V3 Router on Base
    address constant UNI_ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;

    // Aerodrome Router on Base
    address constant AERO_ROUTER   = 0xcF77a3Ba9A5CA399B7c97c74d54e5b1Beb874E43;
    address constant AERO_FACTORY  = 0x420DD381b31aEf6683db6B902084cB0FFECe40Da;

    FlashArb public arb;
    address public owner;

    function setUp() public {
        owner = makeAddr("owner");
        vm.startPrank(owner);
        arb = new FlashArb();
        vm.stopPrank();
    }

    // ── Helper ─────────────────────────────────────────────────────────────
    function _buildUniLeg(
        address tokenIn,
        address tokenOut,
        uint24 fee,
        uint256 amountOutMin
    ) internal pure returns (SwapLeg memory) {
        return SwapLeg({
            dexType: DexType.UniswapV3,
            router: UNI_ROUTER,
            tokenIn: tokenIn,
            tokenOut: tokenOut,
            fee: fee,
            stable: false,
            factory: address(0),
            amountOutMin: amountOutMin
        });
    }

    // ── Tests ──────────────────────────────────────────────────────────────

    /// @notice Verify deployment state
    function test_deployment() public view {
        assertEq(arb.owner(), owner);
        assertEq(arb.totalProfits(), 0);
    }

    /// @notice Non-owner cannot call executeArb
    function test_onlyOwnerCanArb() public {
        SwapLeg[] memory legs = new SwapLeg[](3);
        vm.expectRevert();
        arb.executeArb(legs, 1 ether, 0);
    }

    /// @notice Must pass exactly 3 legs
    function test_rejectsWrongLegCount() public {
        SwapLeg[] memory legs = new SwapLeg[](2);
        vm.prank(owner);
        vm.expectRevert(FlashArb.InvalidLegsLength.selector);
        arb.executeArb(legs, 1 ether, 0);
    }

    /// @notice Direct call to executeOperation must revert (not from Aave)
    function test_rejectsUnauthorizedFlashLoan() public {
        SwapLeg[] memory legs = new SwapLeg[](3);
        bytes memory params = abi.encode(legs, uint256(0));
        vm.expectRevert(FlashArb.UnauthorizedFlashLoan.selector);
        arb.executeOperation(WETH, 1 ether, 0, address(this), params);
    }

    /// @notice Simulate a full arb on a Base fork (unprofitable route reverts cleanly)
    /// @dev This tests the revert safety — an unprofitable arb won't drain you
    function test_unprofitableArbReverts() public {
        // WETH → USDC → DAI → WETH (fees will make this unprofitable)
        SwapLeg[] memory legs = new SwapLeg[](3);
        legs[0] = _buildUniLeg(WETH, USDC, 500, 0);
        legs[1] = _buildUniLeg(USDC, DAI,  100, 0);
        legs[2] = _buildUniLeg(DAI,  WETH, 500, 0);

        // Set an impossibly high minProfit to guarantee revert
        uint256 minProfit = 1000 ether;

        vm.prank(owner);
        vm.expectRevert(); // InsufficientProfit
        arb.executeArb(legs, 1 ether, minProfit);
    }

    /// @notice Owner can withdraw tokens from contract
    function test_withdraw() public {
        // Deal some USDC to the contract
        deal(USDC, address(arb), 1000e6);

        uint256 ownerBefore = IERC20(USDC).balanceOf(owner);
        vm.prank(owner);
        arb.withdrawAll(USDC);
        uint256 ownerAfter = IERC20(USDC).balanceOf(owner);

        assertEq(ownerAfter - ownerBefore, 1000e6);
        assertEq(IERC20(USDC).balanceOf(address(arb)), 0);
    }
}
