import { Abi, Address, Chain, Hex, PublicActions, Transport } from "viem";
import type { BundlerClient, SmartAccount } from "viem/account-abstraction";

export type P256Key = [Hex, Hex];

/**
 * One call inside a user operation: target, optional ETH value, optional
 * calldata. A single `Call` encodes to the account's `execute`, several
 * batch atomically through `executeBatch`.
 */
export type Call = {
    to: Address;
    value?: bigint;
    data?: Hex;
}

/**
 * A call the `ProtocolAdmin` timelock makes on a contract it owns. Same shape as
 * a viem `writeContract`, because that is what it becomes once the delay is served.
 */
export type OwnerCall = {
    address: Address;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
    /** ETH sent with the call. `executor.execute` attaches it from the executing account. */
    value?: bigint;
}

/**
 * Optional operation fields. Both default to zero, which makes the operation id a
 * function of the call alone, so it can be recomputed later from the same
 * arguments. Pass a `salt` to schedule a call the timelock has already run once.
 */
export type OperationOptions = {
    salt?: Hex;
    /** Operation that has to be done before this one can execute. */
    predecessor?: Hex;
}

/**
 * What `schedule` returns. Hand the whole object to `execute`: the timelock
 * recomputes the id from these fields, so anything altered makes it look up an
 * operation that was never scheduled.
 */
export type ScheduledOperation = {
    /** Transaction hash of the `schedule` call, not the operation id. */
    hash: Hex;
    id: Hex;
    target: Address;
    value: bigint;
    payload: Hex;
    predecessor: Hex;
    salt: Hex;
    /** Delay requested. `getTimestamp(id)` is when it can actually run. */
    delay: bigint;
}

/**
 * What `scheduleBatch` returns. A batch hashes differently from a single call, so
 * this stays a separate type: a one-call batch is not the same operation as the
 * same call scheduled on its own, and only `executeBatch` can run it.
 */
export type ScheduledBatchOperation = {
    hash: Hex;
    id: Hex;
    targets: readonly Address[];
    values: readonly bigint[];
    payloads: readonly Hex[];
    predecessor: Hex;
    salt: Hex;
    delay: bigint;
}

/** The device wallet, as an ERC-4337 account on EntryPoint v0.8. */
export type KokioSmartAccount = SmartAccount;

/**
 * Sends user operations and reads contracts through one client. viem's bundler
 * client carries no public actions, so the SDK adds them.
 */
export type KokioSmartAccountClient =
    BundlerClient<Transport, Chain, SmartAccount> & PublicActions<Transport, Chain>;

/**
 * Where a smart wallet client sends its user operations. The endpoint must also
 * answer the ERC-7677 paymaster methods. With neither field set, Pimlico is used,
 * keyed by the API key given to `Kokio`.
 */
export type BundlerOptions = {
    /** Bundler endpoint URL. */
    bundlerUrl?: string;
    /**
     * Transport for the bundler, for when each call needs its own headers, such as
     * a backend that checks who is calling. Wins over `bundlerUrl` when both are set.
     */
    bundlerTransport?: Transport;
};

export type WebAuthnSignature = {
    authenticatorData: Hex,
    clientDataJSON: string,
    challengeIndex: bigint,
    typeIndex: bigint,
    r: bigint,
    s: bigint  
}

export type P256Credential = {
    rawId: Hex;
    clientData: {
      type: string;
      challenge: string;
      origin: string;
      crossOrigin: boolean;
    };
    authenticatorData: Hex;
    signature: {r: Hex, s: Hex};
};

/**
 * Which contract, if any, saw the money for a data bundle move. Mirrors the
 * on-chain `Settlement` enum (CustomStructs.sol) - viem decodes a Solidity enum
 * as its `uint8` position, so the member order here must match exactly.
 */
export enum Settlement {
    DeviceWallet,
    ExternalWallet,
    Fiat,
}

export type DataBundleDetails = {
    // Field names must match the on-chain `DataBundleDetails` struct
    // (CustomStructs.sol) - viem's `as const` ABIs encode by exact key.
    id: Hex;
    priceUSDCents: bigint;
    settlement: Settlement;
}

/** One currency the payment adapter accepts. Mirrors the on-chain `Asset` struct (PaymentAdapter.sol). */
export type Asset = {
    allowed: boolean;
    // USDC, USDT, DAI and USD are true. ETH, TON and ZEC are not.
    isDollarUnit: boolean;
    decimals: number;
    // ERC-20 address, or the zero address for fiat and non-EVM assets.
    token: Address;
}

/** One `deployMoreESIMWalletsForLazyDevice` (or first) transaction, read back from its receipt. */
export type LazyDeploymentBatch = {
    hash: Hex;
    /** Wallets this batch deployed, in the order of the device's identifier list. */
    eSIMWallets: readonly Address[];
    eSIMIdentifiers: readonly string[];
    /** eSIM wallets still waiting after this batch. Zero means the device is done. */
    remaining: bigint;
}

/**
 * What a fully paginated lazy deployment did. `eSIMWallets` and `eSIMIdentifiers`
 * cover the device's whole set, including wallets an earlier call deployed, so a
 * resume can be walked like a fresh deploy. `batches` holds only what this call sent.
 */
export type LazyDeployment = {
    deviceWallet: Address;
    eSIMWallets: readonly Address[];
    eSIMIdentifiers: readonly string[];
    batches: readonly LazyDeploymentBatch[];
    /** Every eSIM wallet already existed, so nothing was sent. */
    alreadyComplete: boolean;
}

/** One `setHistoryForLazyWallet` transaction, read back from its receipt. */
export type LazyHistoryBatch = {
    hash: Hex;
    copied: bigint;
    /** Entries still waiting after this batch. Zero means the copy is done. */
    remaining: bigint;
}

/** What a fully paginated history copy did, for one eSIM. */
export type LazyHistoryCopy = {
    eSIMWallet: Address;
    /** Entries written by this call, across every batch it ran. */
    copied: bigint;
    batches: readonly LazyHistoryBatch[];
    /** The history was already fully copied, so nothing was sent. */
    alreadyComplete: boolean;
}

/** One data bundle an eSIM wallet paid for through the protocol. */
export type ProtocolPayment = {
    /** The offchain order id the purchase spent. */
    paymentReference: Hex;
    dataBundleId: Hex;
    /** 123456n is $1234.56. */
    priceUSDCents: bigint;
    /** What reached the vault, in the token's smallest unit. */
    amountSpent: bigint;
    vault: Address;
}

/**
 * How far a block has settled. `latest` can still be reorged out, `safe` only by
 * an L1 reorg, and `finalized` not at all.
 */
export type Finality = "latest" | "safe" | "finalized";

/** Where a checked transaction landed, to store and check again later. */
export type TransactionFinality = {
    finality: Finality;
    blockNumber: bigint;
    blockHash: Hex;
}

/** Every protocol purchase one eSIM wallet made in one transaction and currency. */
export type ProtocolPaymentCheck = TransactionFinality & {
    /** Total across `payments`, 0n if there were none. */
    priceUSDCents: bigint;
    payments: readonly ProtocolPayment[];
}

/** What one address sent another directly in one ERC-20, in one transaction. */
export type ERC20TransferCheck = TransactionFinality & {
    /** `amount` as cents, counting one token as one dollar and rounding down. */
    priceUSDCents: bigint;
    /** In the token's smallest unit, 0n if nothing was sent. */
    amount: bigint;
}

export type SignedRequest = {
    body: string;
    stamp : {
        stampHeader: string;
        stampHeaderValue: string;
    }
    url: string;
}
