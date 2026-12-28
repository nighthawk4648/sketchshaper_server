import { Router } from "express";
import { verifyAdminAuth } from "../../middlewares/auth/verifyAdminAuth.mjs";
import { deleteRule, requireArea } from "../../middlewares/auth/adminAccess.mjs";
import { history } from "../../modules/admin/logWrites.mjs";
import { handleContactUpload } from "../../middlewares/uploads/contactUpload.mjs";
import contactController from "../../modules/contact/contact.controller.mjs";
import { messageLimit } from "../../modules/contact/contactLimit.mjs";

const contactRouter = Router();

// Anyone visiting the website may submit a message.
contactRouter.post(
  "/",
  messageLimit({ windowMs: 30 * 60 * 1000, max: 2 }),
  handleContactUpload,
  contactController.createContactMessage,
);

// Reading or changing messages is restricted to signed-in administrators.
contactRouter.use(verifyAdminAuth, requireArea("messages"), deleteRule, history.messages);
contactRouter.get("/", contactController.getContactMessages);
contactRouter.get("/:id", contactController.getContactMessage);
contactRouter.get("/:id/attachment", contactController.downloadAttachment);
contactRouter.patch(
  "/:id/status",
  contactController.updateContactMessageStatus,
);
contactRouter.delete("/:id", contactController.deleteContactMessage);

export default contactRouter;
