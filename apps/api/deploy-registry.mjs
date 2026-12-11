import { readFile } from 'node:fs/promises'
import { ContractFactory, Wallet } from 'ethers'
import solc from 'solc'
import { amoyProvider } from './anchors.mjs'

if (!process.env.AMOY_PRIVATE_KEY) throw Error('Set AMOY_PRIVATE_KEY')
const provider = amoyProvider()
try {
  const source = await readFile(new URL('../../contracts/MerkleRootRegistry.sol', import.meta.url), 'utf8')
  const result = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity',
    sources: { 'MerkleRootRegistry.sol': { content: source } },
    settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  })))
  const errors = result.errors?.filter(error => error.severity === 'error') ?? []
  if (errors.length) throw Error(errors.map(error => error.formattedMessage).join('\n'))
  const artifact = result.contracts['MerkleRootRegistry.sol'].MerkleRootRegistry
  const factory = new ContractFactory(artifact.abi, '0x' + artifact.evm.bytecode.object,
    new Wallet(process.env.AMOY_PRIVATE_KEY, provider))
  const contract = await factory.deploy()
  const tx = contract.deploymentTransaction()
  console.log('Deployment transaction:', tx.hash)
  if (!(await tx.wait(1, 120_000))?.status) throw Error('Deployment is not confirmed')
  console.log('AMOY_REGISTRY_ADDRESS=' + await contract.getAddress())
} finally {
  provider.destroy()
}
