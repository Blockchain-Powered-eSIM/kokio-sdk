import { WalletClient } from "viem";
import { _getSmartWallet, _getSmartWalletClient } from "../logic/account-kit/createSmartAccount.js";
import { P256Key, KokioSmartAccountClient, KokioSmartAccount, BundlerOptions } from "../types.js";

export class SmartAccountSubPackage {

    client: WalletClient;
    credentialId;
    rpId;
    pimlicoAPIKey?: string;
    gasPolicyId;

    constructor(client: WalletClient, credentialId: string, rpId: string, pimlicoAPIKey: string | undefined, gasPolicyId: string) {
        this.client = client;
        this.credentialId = credentialId;
        this.rpId = rpId;
        this.pimlicoAPIKey = pimlicoAPIKey;
        this.gasPolicyId = gasPolicyId;
    }

    getSmartWallet (deviceUniqueIdentifier: string, deviceWalletOwnerKey: P256Key, salt: bigint) {
        return _getSmartWallet(this.client, this.credentialId, this.rpId, deviceUniqueIdentifier, deviceWalletOwnerKey, salt);
    }

    /**
     * Client that sends the account's user operations through a bundler, with
     * gas sponsored by the paymaster at the same endpoint. Chain reads go through
     * the wallet client given to `Kokio`, using its own transport.
     *
     * @param options Bundler endpoint, as a URL or a transport. Defaults to Pimlico
     * for the wallet client's chain, keyed by the API key given to `Kokio`.
     */
    getSmartWalletClient (account: KokioSmartAccount, options: BundlerOptions = {}): Promise<KokioSmartAccountClient> {
        return _getSmartWalletClient(this.client, this.pimlicoAPIKey, this.gasPolicyId, account, options);
    }
}
