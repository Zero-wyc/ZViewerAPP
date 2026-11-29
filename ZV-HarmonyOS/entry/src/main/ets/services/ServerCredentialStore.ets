import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';

const encoder = new util.TextEncoder();
const decoder = new util.TextDecoder('utf-8');
interface AssetError extends Error { code?: number; }

export class ServerCredentialStore {
  private alias: Uint8Array;

  constructor(id: string) {
    this.alias = encoder.encode(`zviewer.server.credential.v1.${id}`);
  }

  async load(): Promise<string> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.alias);
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const results = await asset.query(query);
      const secret = results[0]?.get(asset.Tag.SECRET);
      return secret instanceof Uint8Array ? decoder.decode(secret) : '';
    } catch (error) {
      if ((error as AssetError).code === 24000002) return '';
      throw new Error('服务器凭据读取失败');
    }
  }

  async save(secret: string): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.alias);
    const encoded = encoder.encode(secret);
    const update: asset.AssetMap = new Map();
    update.set(asset.Tag.SECRET, encoded);
    try {
      await asset.update(query, update);
      return;
    } catch (error) {
      if ((error as AssetError).code !== 24000002) throw new Error('服务器凭据保存失败');
    }
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.ALIAS, this.alias);
    attributes.set(asset.Tag.SECRET, encoded);
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_FIRST_UNLOCKED);
    try {
      await asset.add(attributes);
    } catch {
      throw new Error('服务器凭据保存失败');
    }
  }

  async remove(): Promise<void> {
    const query: asset.AssetMap = new Map();
    query.set(asset.Tag.ALIAS, this.alias);
    try {
      await asset.remove(query);
    } catch (error) {
      if ((error as AssetError).code !== 24000002) throw new Error('服务器凭据删除失败');
    }
  }
}
