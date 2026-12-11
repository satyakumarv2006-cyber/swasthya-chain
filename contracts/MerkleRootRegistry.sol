// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract MerkleRootRegistry {
    address public immutable publisher = msg.sender;
    mapping(bytes32 => uint256) public anchoredAtBlock;
    event RootAnchored(bytes32 indexed root);

    function anchor(bytes32 root) external {
        require(msg.sender == publisher, "Publisher only");
        require(root != bytes32(0), "Empty root");
        if (anchoredAtBlock[root] == 0) {
            anchoredAtBlock[root] = block.number;
            emit RootAnchored(root);
        }
    }
}
