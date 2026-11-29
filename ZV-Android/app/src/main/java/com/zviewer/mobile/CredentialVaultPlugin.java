package com.zviewer.mobile;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

@CapacitorPlugin(name = "CredentialVault")
public class CredentialVaultPlugin extends Plugin {
    private static final String KEY_ALIAS = "zviewer.server.credential.v1";
    private static final Pattern ID_PATTERN = Pattern.compile("^[A-Za-z0-9-]{8,64}$");
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY_ALIAS, null);
    }

    private File credentialFile() {
        return new File(getContext().getNoBackupFilesDir(), "server-credentials.enc");
    }

    private JSONObject readEntries() throws Exception {
        File file = credentialFile();
        if (!file.exists()) return new JSONObject();
        try (FileInputStream input = new FileInputStream(file); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
        }
    }

    private void writeEntries(JSONObject entries) throws Exception {
        File file = credentialFile();
        if (entries.length() == 0) {
            if (file.exists() && !file.delete()) throw new IOException();
            return;
        }
        File temporary = new File(file.getParentFile(), "server-credentials.enc.tmp");
        try (FileOutputStream output = new FileOutputStream(temporary)) {
            output.write(entries.toString().getBytes(StandardCharsets.UTF_8));
        }
        if (!temporary.renameTo(file)) throw new IOException();
    }

    private interface Operation { JSObject run(String id) throws Exception; }

    private void run(PluginCall call, String message, Operation operation) {
        WORKER.execute(() -> {
            Object value = call.getData().opt("id");
            if (!(value instanceof String) || !ID_PATTERN.matcher((String) value).matches()) {
                call.reject("凭据参数无效");
                return;
            }
            try {
                call.resolve(operation.run((String) value));
            } catch (Exception error) {
                // Capacitor 会记录异常，只保留异常类型。
                call.reject(message, new Exception(error.getClass().getSimpleName()));
            }
        });
    }

    @PluginMethod
    public void save(PluginCall call) {
        Object value = call.getData().opt("secret");
        if (!(value instanceof String) || ((String) value).length() > 1024) {
            call.reject("凭据参数无效");
            return;
        }
        run(call, "凭据保存失败", id -> {
            JSONObject entries = readEntries();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
            JSONObject entry = new JSONObject();
            entry.put("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            entry.put("data", Base64.encodeToString(cipher.doFinal(((String) value).getBytes(StandardCharsets.UTF_8)), Base64.NO_WRAP));
            entries.put(id, entry);
            writeEntries(entries);
            return new JSObject();
        });
    }

    @PluginMethod
    public void read(PluginCall call) {
        run(call, "凭据读取失败", id -> {
            JSONObject entry = readEntries().optJSONObject(id);
            if (entry == null) return new JSObject().put("secret", "");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] iv = Base64.decode(entry.getString("iv"), Base64.NO_WRAP);
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, iv));
            cipher.updateAAD(id.getBytes(StandardCharsets.UTF_8));
            byte[] secret = cipher.doFinal(Base64.decode(entry.getString("data"), Base64.NO_WRAP));
            return new JSObject().put("secret", new String(secret, StandardCharsets.UTF_8));
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        run(call, "凭据删除失败", id -> {
            JSONObject entries = readEntries();
            if (entries.remove(id) != null) writeEntries(entries);
            return new JSObject();
        });
    }
}
