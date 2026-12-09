const encoder = new TextEncoder();
const decoder = new TextDecoder();
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function encode(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
}

export function chatCheckpoint(secret, body) {
  let key;
  let binding;
  function material() {
    key ??= crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign','verify']);
    const {model, messages, query, deep, research, review, temperature} = body;
    binding ??= crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify([
      model, messages.map(({role,content}) => [role,content]), query, deep === true,
      research === true, review === true, temperature
    ]))).then(buffer => encode(new Uint8Array(buffer)));
    return Promise.all([key, binding]);
  }

  return {
    async write(data) {
      const [signingKey, fingerprint] = await material();
      const payload = encode(encoder.encode(JSON.stringify({version:1, time:Date.now(), fingerprint, data})));
      const signature = await crypto.subtle.sign('HMAC', signingKey, encoder.encode('HotteAI checkpoint ' + payload));
      return payload + '.' + encode(new Uint8Array(signature));
    },
    async read(token) {
      try {
        const [payload, signature, extra] = token.split('.');
        if (!payload || !signature || extra !== undefined) return null;
        const [signingKey, fingerprint] = await material();
        const valid = await crypto.subtle.verify('HMAC', signingKey, decode(signature), encoder.encode('HotteAI checkpoint ' + payload));
        if (!valid) return null;
        const checkpoint = JSON.parse(decoder.decode(decode(payload)));
        return checkpoint.version === 1 && checkpoint.fingerprint === fingerprint
          && checkpoint.time <= Date.now() && Date.now() - checkpoint.time <= MAX_AGE_MS
          ? checkpoint.data : null;
      } catch {
        return null;
      }
    }
  };
}
