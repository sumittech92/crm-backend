import Joi from "joi";
import { validateWith } from "../utilis/records.js";

const time = Joi.string().trim().pattern(/^([01]\d|2[0-3]):[0-5]\d$/).allow("", null).optional().messages({ "string.pattern.base": "Time must be HH:mm (24-hour)" });
const fields = Joi.object({
  name: Joi.string().trim().max(100).required(),
  // Schools are limited to primary classes in the service; coaching uses its course names.
  className: Joi.string().trim().max(80).required(),
  date: Joi.string().trim().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ "string.pattern.base": "Date must be YYYY-MM-DD" }),
  startTime: time,
  endTime: time,
  venue: Joi.string().trim().max(100).allow("", null).optional(),
  maxMarks: Joi.number().integer().min(1).max(1000).required(),
  passMarks: Joi.number().integer().min(0).max(1000).required(),
  instructions: Joi.string().trim().max(1000).allow("", null).optional(),
  cancelled: Joi.boolean().optional(),
  registrationOpen: Joi.boolean().optional(),
  resultsPublished: Joi.boolean().optional(),
});

export const validateCreateEntrance = validateWith(fields.required());
export const validateUpdateEntrance = validateWith(fields.fork(["name", "className", "date", "maxMarks", "passMarks"], (schema) => schema.optional()).min(1));
export const validateEntranceCandidates = validateWith(Joi.object({
  candidates: Joi.array().max(500).items(Joi.object({
    rollNo: Joi.string().trim().max(30).allow("", null).optional(),
    enquiryCode: Joi.string().trim().pattern(/^\d{6}$/).allow("", null).optional(),
    studentName: Joi.string().trim().max(80).required(),
    parentName: Joi.string().trim().max(80).allow("", null).optional(),
    phoneNumber: Joi.string().trim().pattern(/^\d{10}$/).allow("", null).optional().messages({ "string.pattern.base": "Phone must be 10 digits" }),
    marks: Joi.number().min(0).max(1000).allow(null).optional(),
    remarks: Joi.string().trim().max(200).allow("", null).optional(),
    source: Joi.string().valid("office", "website").optional(),
  })).required(),
}).required());

/** Website registration for an entrance test (no sign-in). */
export const validatePublicRegistration = validateWith(Joi.object({
  studentName: Joi.string().trim().max(60).required(),
  parentName: Joi.string().trim().max(60).required(),
  phoneNumber: Joi.string().trim().pattern(/^[6-9]\d{9}$/).required().messages({ "string.pattern.base": "Mobile number must be a valid 10-digit mobile number" }),
  address: Joi.string().trim().max(250).allow("", null).optional(),
}).required());
/** Parents look up an admit card / result with roll no. + mobile. */
export const validatePublicLookup = validateWith(Joi.object({
  rollNo: Joi.string().trim().max(30).required(),
  phoneNumber: Joi.string().trim().pattern(/^\d{10}$/).required().messages({ "string.pattern.base": "Enter the 10-digit mobile number used at registration" }),
}).required());
