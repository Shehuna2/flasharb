// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../contracts/FlashArb.sol";

/**
 * @notice Deploy FlashArb to Base mainnet
 *
 * Usage:
 *   forge script script/Deploy.s.sol \
 *     --rpc-url $BASE_RPC_URL \
 *     --private-key $PRIVATE_KEY \
 *     --broadcast \
 *     --verify \
 *     --etherscan-api-key $BASESCAN_API_KEY
 */
contract DeployFlashArb is Script {
    function run() external {
        uint256 deployerPrivateKey = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(deployerPrivateKey);

        console.log("Deploying FlashArb...");
        console.log("Deployer:", deployer);
        console.log("Balance:", deployer.balance);

        vm.startBroadcast(deployerPrivateKey);

        FlashArb arb = new FlashArb();

        vm.stopBroadcast();

        console.log("===========================================");
        console.log("FlashArb deployed to:", address(arb));
        console.log("Owner:", arb.owner());
        console.log("Aave Pool:", address(arb.aavePool()));
        console.log("===========================================");
        console.log("Add to .env:");
        console.log("FLASH_ARB_CONTRACT=", address(arb));
    }
}
