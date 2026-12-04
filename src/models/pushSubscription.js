import mongoose from 'mongoose'

// One per browser that asked for notifications: where its push service takes them
// (`endpoint`), and the keys they are encrypted with for it. It belongs to the device
// session it was made under — signing that device out, or deleting the account, removes
// it — so only accounts have any.
const pushSubscriptionSchema = new mongoose.Schema({
    userId: { type: String, required: true, index: true },
    /** The device session (its id, as a string). */
    sessionId: { type: String, required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    keys: new mongoose.Schema({ p256dh: { type: String, required: true }, auth: { type: String, required: true } }, { _id: false }),
    createdAt: { type: Date, default: Date.now },
    /** When a push service last took a notification for it. */
    lastSuccessAt: Date,
})

export const PushSubscription = mongoose.model('PushSubscription', pushSubscriptionSchema)
