// The words agent CLIs use when they need a sign-in first (real texts in test/workspace-signin.test.mjs).

/** True when a tool's error text says "sign in", so the screen can offer it. */
export function isSignedOutError(text) {
  return /authentication (?:is )?required|not (?:logged|signed) in|unauthenticated|authentication_(?:error|failed)|(?:please )?run \/login|(?:oauth |access )?token (?:has |is )?expired|please (?:log|sign) in/i.test(String(text ?? ''));
}
