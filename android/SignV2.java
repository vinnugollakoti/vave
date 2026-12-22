// Offline signer for this project's small, comment-free ZIPs (Android 8+).
// Format: https://source.android.com/docs/security/features/apksigning/v2
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.file.*;
import java.security.*;
import java.util.Arrays;
import static java.nio.ByteOrder.LITTLE_ENDIAN;

class SignV2 {
    static byte[] join(byte[]... parts) {
        var out = new ByteArrayOutputStream();
        for (byte[] part : parts) out.writeBytes(part);
        return out.toByteArray();
    }
    static byte[] word(int value) {
        return ByteBuffer.allocate(4).order(LITTLE_ENDIAN).putInt(value).array();
    }
    static byte[] size(long value) {
        return ByteBuffer.allocate(8).order(LITTLE_ENDIAN).putLong(value).array();
    }
    static byte[] field(byte[] content) {
        return join(word(content.length), content);
    }
    static byte[] digest(byte[]... regions) throws GeneralSecurityException {
        var sha = MessageDigest.getInstance("SHA-256");
        var chunks = new ByteArrayOutputStream();
        for (byte[] region : regions) {
            for (int i = 0; i < region.length; i += 1048576) {
                int count = Math.min(1048576, region.length - i);
                sha.update((byte)0xa5);
                sha.update(word(count));
                sha.update(region, i, count);
                chunks.writeBytes(sha.digest());
            }
        }
        sha.update((byte)0x5a);
        sha.update(word(chunks.size()/32));
        return sha.digest(chunks.toByteArray());
    }
    static byte[] record(byte[] data) {
        return field(field(join(word(0x0103), field(data))));
    }
    public static void main(String[] args) throws Exception {
        char[] password = "android".toCharArray();
        var store = KeyStore.getInstance("PKCS12");
        try (var input = Files.newInputStream(Path.of(args[0]))) {
            store.load(input, password);
        }
        var cert = store.getCertificate("vave");
        var path = Path.of(args[1]);
        var zip = Files.readAllBytes(path);
        int end = zip.length - 22;
        var buf = ByteBuffer.wrap(zip).order(LITTLE_ENDIAN);
        int central = buf.getInt(end + 16);
        if (buf.getInt(end) != 0x06054b50 || buf.getShort(end + 20) != 0 ||
            central + buf.getInt(end + 12) != end) throw new IllegalArgumentException("Unexpected ZIP layout");
        var files = Arrays.copyOf(zip, central);
        var directory = Arrays.copyOfRange(zip, central, end);
        var footer = Arrays.copyOfRange(zip, end, zip.length);
        var data = join(record(digest(files, directory, footer)), field(field(cert.getEncoded())), word(0));
        var signer = Signature.getInstance("SHA256withRSA");
        signer.initSign((PrivateKey)store.getKey("vave", password));
        signer.update(data);
        var entry = join(field(data), record(signer.sign()), field(cert.getPublicKey().getEncoded()));
        var pair = join(word(0x7109871a), field(field(entry)));
        var length = size(pair.length + 32L);
        var block = join(length, size(pair.length), pair, length,
                         "APK Sig Block 42".getBytes(java.nio.charset.StandardCharsets.US_ASCII));
        ByteBuffer.wrap(footer).order(LITTLE_ENDIAN).putInt(16, central + block.length);
        Files.write(path, join(files, block, directory, footer));
    }
}
