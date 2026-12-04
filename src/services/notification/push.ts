import fs from "fs";
import { cert, getApps, initializeApp, type ServiceAccount } from "firebase-admin/app";
import { getMessaging, type Messaging } from "firebase-admin/messaging";
import DeviceToken from "../../model/notification/deviceToken.js";

/** Tokens FCM accepts per multicast call. */
const BATCH = 500;
/** FCM errors meaning the token will never work again, so it is deleted. */
const DEAD_TOKEN_ERRORS = new Set(["messaging/registration-token-not-registered", "messaging/invalid-registration-token"]);

export type PushMessage = { title: string; body?: string | null; link?: string | null; type?: string };

let messaging: Messaging | null | undefined;

/**
 * Firebase service account, from FIREBASE_SERVICE_ACCOUNT_PATH (path to the downloaded JSON) or
 * FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY. Null when not configured.
 */
function serviceAccount(): ServiceAccount | null {
  const path = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  if (path) {
    const json = JSON.parse(fs.readFileSync(path, "utf8"));
    return { projectId: json.project_id, clientEmail: json.client_email, privateKey: json.private_key };
  }
  const { FIREBASE_PROJECT_ID: projectId, FIREBASE_CLIENT_EMAIL: clientEmail, FIREBASE_PRIVATE_KEY: key } = process.env;
  if (projectId && clientEmail && key) return { projectId, clientEmail, privateKey: key.replace(/\\n/g, "\n") };
  return null;
}

/** Firebase Messaging, set up once on first use. Null (push turned off) when Firebase isn't configured or fails to start. */
function client(): Messaging | null {
  if (messaging !== undefined) return messaging;
  try {
    const account = serviceAccount();
    if (!account) {
      console.warn("Push notifications are off: Firebase is not configured (see FIREBASE_* in .env.example).");
      return (messaging = null);
    }
    const app = getApps()[0] ?? initializeApp({ credential: cert(account) });
    messaging = getMessaging(app);
  } catch (error) {
    console.error("Push notifications are off: Firebase failed to start:", error);
    messaging = null;
  }
  return messaging;
}

/** Browser push (Firebase Cloud Messaging) alongside the in-app notifications. Does nothing when Firebase isn't configured. */
export class PushService {

  static get enabled() { return !!client(); }

  /** Saves the browser's token for the user (moving it from whoever had it before). */
  static async register(userId: unknown, token: string, userAgent?: string | null) {
    await DeviceToken.findOneAndUpdate({ token }, { $set: { user: userId, userAgent: userAgent?.slice(0, 300) || null } }, { upsert: true });
  }

  static async unregister(userId: unknown, token: string) {
    await DeviceToken.deleteOne({ token, user: userId });
  }

  /** Sends one push to every registered browser of the users and deletes tokens FCM rejects. Never throws. */
  static async send(userIds: string[], message: PushMessage) {
    try {
      const fcm = client();
      if (!fcm || !userIds.length) return;
      const tokens: string[] = await DeviceToken.find({ user: { $in: userIds } }).distinct("token");
      const dead: string[] = [];
      for (let start = 0; start < tokens.length; start += BATCH) {
        const batch = tokens.slice(start, start + BATCH);
        // Data-only message: the service worker shows it, so the click opens the right page.
        const result = await fcm.sendEachForMulticast({
          tokens: batch,
          data: { title: message.title, body: message.body ?? "", link: message.link ?? "", type: message.type ?? "general" },
          webpush: { headers: { Urgency: "high", TTL: String(24 * 60 * 60) } },
        });
        result.responses.forEach((response, index) => {
          if (!response.success && DEAD_TOKEN_ERRORS.has(response.error?.code ?? "")) dead.push(batch[index]);
        });
      }
      if (dead.length) await DeviceToken.deleteMany({ token: { $in: dead } });
    } catch (error) {
      console.error("Push notification error:", error);
    }
  }
}
