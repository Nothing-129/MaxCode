package app.codeg.web;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.SharedPreferences;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class SecureConfigUpgradeTest {
    private final Context context = RuntimeEnvironment.getApplication();
    private final SharedPreferences before = context.getSharedPreferences(
            "codeg_web_secure_config_v1", Context.MODE_PRIVATE);
    private final SharedPreferences after = context.getSharedPreferences(
            "maxcode_web_secure_config_v1", Context.MODE_PRIVATE);

    @Test
    public void freshInstallDoesNotSelectOriginalKeystoreAlias() {
        new SecureConfigStore(context);
        assertFalse(after.contains("use_original_encryption_key"));
        assertTrue(before.getAll().isEmpty());
    }

    @Test
    public void copiesEncryptedConnectionsOnceAndHonorsRemoval() {
        String catalog = "[{\"id\":\"stable\",\"token_ciphertext\":\"opaque\",\"token_iv\":\"iv\"}]";
        before.edit().putString("connections_json_v2", catalog)
                .putString("active_connection_id_v2", "stable").apply();
        new SecureConfigStore(context);
        assertEquals(catalog, after.getString("connections_json_v2", null));
        assertEquals("stable", after.getString("active_connection_id_v2", null));
        assertTrue(after.getBoolean("use_original_encryption_key", false));

        after.edit().putString("connections_json_v2", "[]").remove("active_connection_id_v2").apply();
        new SecureConfigStore(context);
        assertEquals("[]", after.getString("connections_json_v2", null));
        assertFalse(after.contains("active_connection_id_v2"));
        assertEquals(catalog, before.getString("connections_json_v2", null));
    }

    @Test
    public void retainsTheOldSingleConnectionAndItsIv() {
        before.edit().putString("server_url", "https://example.test")
                .putString("token_ciphertext", "opaque").putString("token_iv", "iv").apply();
        new SecureConfigStore(context);
        for (String field : new String[] {"server_url", "token_ciphertext", "token_iv"}) {
            assertEquals(before.getString(field, null), after.getString(field, null));
        }
        assertTrue(after.getBoolean("use_original_encryption_key", false));
    }
}
