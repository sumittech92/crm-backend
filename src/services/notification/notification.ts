import HttpStatus from "http-status-codes";
import mongoose from "mongoose";
import Notification, { NotificationType } from "../../model/notification/notification.js";
import AuthModel from "../../model/Auth/auth.js";
import StudentDetailsModel from "../../model/students/studentInfo.js";
import Teacher from "../../model/teacher/teacherInfo.js";
import Batch from "../../model/teacher/batchModel.js";
import Course from "../../model/teacher/courseModel.js";
import Task from "../../model/task/task.js";
import { BatchService } from "../teacher/batchServices.js";
import { escapeRegex, todayKey } from "../../utilis/ownerScope.js";
import { statusError } from "../../utilis/records.js";
import { PushService } from "./push.js";

export type NotificationPayload = { type: NotificationType; title: string; body?: string | null; link?: string | null; adminId?: unknown };

const LIST_LIMIT = 30;
const dayKey = (date: Date | string) => new Date(date).toISOString().slice(0, 10);
const listHas = (text: unknown, name: string) => new RegExp(`(^|,)\\s*${escapeRegex(name)}\\s*(,|$)`, "i").test(String(text ?? ""));
const shortDate = (date: Date | string) => new Date(date).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
const rupees = (amount: number) => `₹${Number(amount || 0).toLocaleString("en-IN")}`;
const clip = (text: unknown, length = 160) => { const value = String(text ?? "").replace(/\s+/g, " ").trim(); return value.length > length ? `${value.slice(0, length - 1)}…` : value; };
const STUDENT_FIELDS = "studentId parentId fullName workType schoolInfo.className schoolInfo.section coachingInfo.course coachingInfo.className coachingInfo.batchTiming";

/**
 * In-app notifications raised automatically by activity (enquiries, fee payments, notices, homework, results...).
 * Every `on…` hook and `notify` log and swallow their own errors, so the action that raised them never fails because of a notification.
 */
export class NotificationService {

  /** Saves one notification per recipient (duplicates and empty ids dropped). Never throws. */
  static async notify(recipientIds: unknown[], payload: NotificationPayload) {
    try {
      const recipients = [...new Set(recipientIds.filter(Boolean).map(String))].filter(id => mongoose.Types.ObjectId.isValid(id));
      if (!recipients.length) return;
      const title = clip(payload.title, 120);
      const body = payload.body ? clip(payload.body) : null;
      await Notification.insertMany(recipients.map(recipient => ({
        recipient, adminId: payload.adminId ?? null, type: payload.type, title, body, link: payload.link ?? null,
      })), { ordered: false });
      // Browser push as well (no-op when Firebase isn't configured); not awaited so the action isn't slowed down.
      void PushService.send(recipients, { title, body, link: payload.link ?? null, type: payload.type });
    } catch (error) {
      console.error("Notification error:", error);
    }
  }

  /** Runs a hook's recipient lookup and sends, logging instead of throwing. */
  private static async safely(label: string, work: () => Promise<unknown>) {
    try { await work(); } catch (error) { console.error(`Notification (${label}) error:`, error); }
  }

  // ---------- recipients ----------

  /** The institute owner's Auth id (owners are their own adminId). */
  static owner(adminId: unknown) {
    return adminId ? [adminId] : [];
  }

  /** Auth ids of the institute's teachers (not inactive). */
  static async teachersOf(adminId: unknown) {
    if (!adminId) return [];
    return Teacher.find({ adminId, status: { $ne: "inactive" } }).distinct("teacherId");
  }

  /**
   * Active students of the institute, optionally narrowed to some batches / sections, or to a course / class
   * (its batches plus students enrolled in it by name), like the portal matches notices.
   */
  static async studentsOf(adminId: unknown, { batchIds = [], courseId = null }: { batchIds?: unknown[]; courseId?: unknown } = {}) {
    if (!adminId) return [];
    const students = await StudentDetailsModel.find({ adminId, status: "active" }).select(STUDENT_FIELDS).lean();
    if (!batchIds.length && !courseId) return students;
    const batches = batchIds.length
      ? await Batch.find({ adminId, _id: { $in: batchIds } }).lean()
      : await Batch.find({ adminId, courseId }).lean();
    const courseIds = [...batches.map(batch => batch.courseId), ...(courseId ? [courseId] : [])];
    const courseNames = new Map((await Course.find({ _id: { $in: courseIds } }).select("name").lean()).map(course => [String(course._id), course.name]));
    const enrolledIn = batchIds.length ? null : courseNames.get(String(courseId));
    return students.filter(student =>
      batches.some(batch => BatchService.studentInBatch(student, batch, courseNames.get(String(batch.courseId)))) ||
      (!!enrolledIn && listHas(student.workType === "school" ? student.schoolInfo?.className : student.coachingInfo?.course || student.coachingInfo?.className, enrolledIn)));
  }

  /** Sends to the students and (with `parentLink`, defaulting to the same link) their parents. */
  static async notifyStudents(students: Record<string, any>[], payload: NotificationPayload, parentLink?: string | null) {
    await this.notify(students.map(student => student.studentId), payload);
    await this.notify(students.map(student => student.parentId), { ...payload, link: parentLink === undefined ? payload.link : parentLink });
  }

  // ---------- activity hooks (fire and forget: `void NotificationService.onX(...)`) ----------

  /** Owner: a visitor sent (or repeated) an admission enquiry from the public website. */
  static onWebsiteEnquiry(enquiry: Record<string, any>, updated: boolean) {
    return this.safely("enquiry", () => this.notify(this.owner(enquiry.adminId), {
      type: "enquiry", adminId: enquiry.adminId, link: "/client/admissions",
      title: updated ? "Admission enquiry repeated" : "New admission enquiry",
      body: [enquiry.studentName, enquiry.className, "from the website"].filter(Boolean).join(" · "),
    }));
  }

  /** Owner: a student / parent submitted a fee payment from the portal for verification. */
  static onFeeSubmitted(student: Record<string, any>, submission: Record<string, any>, submittedBy: string | null) {
    return this.safely("fee submitted", () => this.notify(this.owner(student.adminId), {
      type: "feeSubmitted", adminId: student.adminId, link: "/client/fees",
      title: "Fee payment to verify",
      body: `${student.fullName || "A student"} · ${rupees(submission.amount)} for ${submission.period} by ${submission.mode}${submittedBy ? ` (${submittedBy})` : ""}`,
    }));
  }

  /** Student + parent: the office approved or rejected their portal fee payment. */
  static onFeeReviewed(submission: Record<string, any>, approved: boolean) {
    return this.safely("fee reviewed", async () => {
      const student = await StudentDetailsModel.findById(submission.student).select(STUDENT_FIELDS).lean();
      if (!student) return;
      await this.notifyStudents([student], {
        type: approved ? "feeApproved" : "feeRejected", adminId: submission.adminId, link: "/student/fees",
        title: approved ? "Fee payment approved" : "Fee payment rejected",
        body: approved
          ? `${rupees(submission.amount)} for ${submission.period} is verified${submission.receiptNo ? ` · Receipt ${submission.receiptNo}` : ""}`
          : `${rupees(submission.amount)} for ${submission.period}: ${submission.reviewNote || "Please contact the office."}`,
      });
    });
  }

  /** The teacher who gave the assignment (or the owner): a student submitted their file. */
  static onTaskSubmitted(student: Record<string, any>, taskCode: string, resubmitted: boolean) {
    return this.safely("task submitted", async () => {
      const task = await Task.findOne({ taskCode, adminId: student.adminId }).select("title subject createdBy adminId").lean();
      if (!task) return;
      const creator = task.createdBy ? await AuthModel.findById(task.createdBy).select("role").lean() : null;
      const toTeacher = creator?.role === "teacher";
      await this.notify(toTeacher ? [creator._id] : this.owner(task.adminId), {
        type: "taskSubmitted", adminId: task.adminId, link: toTeacher ? "/client/assignments" : "/client/dashboard",
        title: resubmitted ? "Assignment re-submitted" : "Assignment submitted",
        body: `${student.fullName || "A student"} · ${task.title} (${task.subject})`,
      });
    });
  }

  /**
   * A live, published notice: teachers for "everyone" / "teachers"; students and parents for "everyone" / "students"
   * (narrowed to the notice's course and batches). The person who posted it is not notified.
   * Scheduled notices (publish date in the future) and drafts send nothing.
   */
  static onNoticePublished(notice: Record<string, any>) {
    return this.safely("notice", async () => {
      if (notice.status !== "published" || dayKey(notice.publishDate) > todayKey()) return;
      if (notice.expiryDate && dayKey(notice.expiryDate) < todayKey()) return;
      const skip = (ids: unknown[]) => ids.filter(id => String(id) !== String(notice.createdBy));
      const payload = { type: "notice" as const, adminId: notice.adminId, title: `Notice: ${notice.title}`, body: notice.description };
      if (notice.audience !== "students") await this.notify(skip(await this.teachersOf(notice.adminId)), { ...payload, link: "/client/notices" });
      if (notice.audience !== "teachers") {
        const students = await this.studentsOf(notice.adminId, { batchIds: notice.batchIds || [], courseId: notice.courseId });
        await this.notify(skip(students.flatMap(student => [student.studentId, student.parentId])), { ...payload, link: "/student/notices" });
      }
    });
  }

  /** Students of the section / batch and their parents: new homework or assignment. */
  static onTaskCreated(task: Record<string, any>) {
    return this.safely("task created", async () => {
      if (task.status === "closed") return;
      const students = await this.studentsOf(task.adminId, { batchIds: [task.batchId] });
      const homework = task.kind === "homework";
      await this.notifyStudents(students, {
        type: homework ? "homework" : "assignment", adminId: task.adminId,
        link: homework && task.workType === "school" ? "/student/homework" : "/student/assignments",
        title: `New ${homework ? "homework" : "assignment"} · ${task.subject}`,
        body: `${task.title} · due ${shortDate(task.dueDate)}`,
      }, "/student/dashboard");
    });
  }

  /** Students who sat the test / exam and their parents: results are published. */
  static onResultsPublished(test: Record<string, any>) {
    return this.safely("results", async () => {
      const students = await this.studentsOf(test.adminId, { batchIds: test.batchIds || [], courseId: test.courseId });
      await this.notifyStudents(students, {
        type: "result", adminId: test.adminId, link: "/student/results",
        title: "Results published", body: `${test.name} results are out. Tap to see the marks.`,
      });
    });
  }

  // ---------- API (signed-in user only) ----------

  /** The latest notifications of the signed-in user and how many are unread. */
  static async list(userId: unknown) {
    const [items, unreadCount] = await Promise.all([
      Notification.find({ recipient: userId }).sort({ createdAt: -1 }).limit(LIST_LIMIT)
        .select("type title body link read createdAt").lean(),
      Notification.countDocuments({ recipient: userId, read: false }),
    ]);
    return { items, unreadCount };
  }

  static async markRead(userId: unknown, id: string) {
    if (!mongoose.Types.ObjectId.isValid(id)) throw statusError("Invalid notification ID", HttpStatus.BAD_REQUEST);
    const saved = await Notification.findOneAndUpdate({ _id: id, recipient: userId }, { $set: { read: true } }, { new: true })
      .select("type title body link read createdAt").lean();
    if (!saved) throw statusError("Notification not found", HttpStatus.NOT_FOUND);
    return { notification: saved, unreadCount: await Notification.countDocuments({ recipient: userId, read: false }) };
  }

  static async markAllRead(userId: unknown) {
    const result = await Notification.updateMany({ recipient: userId, read: false }, { $set: { read: true } });
    return { updated: result.modifiedCount, unreadCount: 0 };
  }
}
