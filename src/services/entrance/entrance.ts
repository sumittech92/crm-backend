import HttpStatus from "http-status-codes";
import EntranceTest, { primaryClasses } from "../../model/entrance/entrance.js";
import Admission, { openEnquiryStatuses } from "../../model/admission/admission.js";
import type { StaffScope } from "../../utilis/ownerScope.js";
import { parseDay, todayKey } from "../../utilis/ownerScope.js";
import { blankToNull, findScoped, insertWithCode, minutes, statusError } from "../../utilis/records.js";
import { AdmissionService } from "../admission/admission.js";
import { NotificationService } from "../notification/notification.js";
import { generateSixDigitId } from "../../utilis/generateId.js";

const FIELDS = ["name", "className", "startTime", "endTime", "venue", "maxMarks", "passMarks", "instructions", "cancelled", "registrationOpen", "resultsPublished"];

export type EntranceStatus = "scheduled" | "completed" | "cancelled";
export type CandidateResult = "pending" | "qualified" | "notQualified";

export class EntranceService {

  static statusOf(test: Record<string, any>): EntranceStatus {
    if (test.cancelled) return "cancelled";
    return new Date(test.date).toISOString().slice(0, 10) < todayKey() ? "completed" : "scheduled";
  }

  /** Adds each candidate's result and rank (by marks, ties share a rank) and the test totals. */
  private static present(test: Record<string, any>) {
    const marked = (test.candidates || []).filter(candidate => candidate.marks != null).map(candidate => candidate.marks as number).sort((a, b) => b - a);
    const candidates = (test.candidates || []).map(candidate => ({
      ...candidate,
      result: (candidate.marks == null ? "pending" : candidate.marks >= test.passMarks ? "qualified" : "notQualified") as CandidateResult,
      rank: candidate.marks == null ? null : marked.indexOf(candidate.marks) + 1,
    }));
    const scores = candidates.filter(candidate => candidate.marks != null).map(candidate => candidate.marks as number);
    return {
      ...test, candidates, status: this.statusOf(test),
      qualified: candidates.filter(candidate => candidate.result === "qualified").length,
      marked: scores.length,
      topScore: scores.length ? Math.max(...scores) : null,
      averageScore: scores.length ? Math.round(scores.reduce((sum, value) => sum + value, 0) / scores.length * 10) / 10 : null,
    };
  }

  private static prepare(input: Record<string, any>, current: Record<string, any> = {}, workType: string = current.workType) {
    const data: Record<string, any> = {};
    if (input.className !== undefined && workType === "school" && !(primaryClasses as readonly string[]).includes(input.className)) {
      throw statusError("School entrance tests are only for Nursery to Class 5", HttpStatus.BAD_REQUEST);
    }
    for (const field of FIELDS) if (input[field] !== undefined) data[field] = blankToNull(input[field]);
    if (input.date !== undefined) data.date = parseDay(input.date, "test date");
    const maxMarks = data.maxMarks ?? current.maxMarks, passMarks = data.passMarks ?? current.passMarks;
    if (passMarks > maxMarks) throw statusError("Pass marks cannot be more than max marks", HttpStatus.BAD_REQUEST);
    const start = data.startTime !== undefined ? data.startTime : current.startTime, end = data.endTime !== undefined ? data.endTime : current.endTime;
    if (start && end && minutes(end) <= minutes(start)) throw statusError("End time must be after the start time", HttpStatus.BAD_REQUEST);
    return data;
  }

  /** Upcoming tests first (soonest first), then past ones (latest first). */
  static async list(scope: StaffScope) {
    const today = todayKey();
    const key = (test: Record<string, any>) => new Date(test.date).toISOString().slice(0, 10);
    return (await EntranceTest.find(scope).lean()).map(test => this.present(test)).sort((a, b) => {
      const aPast = key(a) < today, bPast = key(b) < today;
      if (aPast !== bPast) return aPast ? 1 : -1;
      return aPast ? key(b).localeCompare(key(a)) : key(a).localeCompare(key(b));
    });
  }

  static async create(input: Record<string, any>, workType: string, adminId: unknown) {
    const created = await insertWithCode(EntranceTest, "entranceCode", { ...this.prepare(input, {}, workType), adminId, workType });
    return this.present(created.toObject());
  }

  static async update(identifier: string, input: Record<string, any>, scope: StaffScope) {
    const existing = await findScoped(EntranceTest, "entranceCode", identifier, scope, "entrance test");
    const data = this.prepare(input, existing);
    const maxMarks = data.maxMarks ?? existing.maxMarks;
    if ((existing.candidates || []).some(candidate => candidate.marks != null && candidate.marks > maxMarks)) {
      throw statusError("Some candidates have more marks than the new max marks", HttpStatus.BAD_REQUEST);
    }
    const saved = await EntranceTest.findByIdAndUpdate(existing._id, { $set: data }, { new: true, runValidators: true }).lean();
    return this.present(saved);
  }

  /** Replaces the candidate list (with marks) in one save. */
  static async saveCandidates(identifier: string, candidates: Record<string, any>[], scope: StaffScope) {
    const existing = await findScoped(EntranceTest, "entranceCode", identifier, scope, "entrance test");
    if (candidates.some(candidate => candidate.marks != null && candidate.marks > existing.maxMarks)) {
      throw statusError(`Marks cannot be more than ${existing.maxMarks}`, HttpStatus.BAD_REQUEST);
    }
    const codes = candidates.map(candidate => candidate.enquiryCode).filter(Boolean);
    if (new Set(codes).size !== codes.length) throw statusError("An applicant is added twice", HttpStatus.BAD_REQUEST);
    // Keep roll numbers already given; new candidates get the next free one ("E-<test code>-001").
    const used = new Set(candidates.map(candidate => candidate.rollNo).filter(Boolean));
    if (used.size !== candidates.filter(candidate => candidate.rollNo).length) throw statusError("Two candidates have the same roll number", HttpStatus.BAD_REQUEST);
    let next = 1;
    const nextRoll = () => { let roll; do { roll = `E-${existing.entranceCode}-${String(next++).padStart(3, "0")}`; } while (used.has(roll)); used.add(roll); return roll; };
    const clean = candidates.map(candidate => ({
      rollNo: candidate.rollNo || nextRoll(),
      enquiryCode: blankToNull(candidate.enquiryCode), studentName: candidate.studentName, parentName: blankToNull(candidate.parentName),
      phoneNumber: blankToNull(candidate.phoneNumber), marks: candidate.marks ?? null, remarks: blankToNull(candidate.remarks),
      source: candidate.source === "website" ? "website" : "office",
    }));
    const saved = await EntranceTest.findByIdAndUpdate(existing._id, { $set: { candidates: clean } }, { new: true, runValidators: true }).lean();
    return this.present(saved);
  }

  static async remove(identifier: string, scope: StaffScope) {
    const existing = await findScoped(EntranceTest, "entranceCode", identifier, scope, "entrance test");
    await EntranceTest.deleteOne({ _id: existing._id });
    return { message: "Entrance test deleted successfully", entrance: existing };
  }

  /** Open admission enquiries for a primary class, to add as candidates. */
  static async applicants(scope: StaffScope, className: string) {
    return Admission.find({ ...scope, className, status: { $in: openEnquiryStatuses } })
      .select("enquiryCode studentName parentName phoneNumber className status").sort({ studentName: 1 }).lean();
  }

  // ---------------------------------------------------------------- Results → Admissions

  /**
   * Moves marked candidates on in Admissions: qualified → "joined", not qualified → "rejected". Candidates added by hand
   * get an enquiry first (so every result is on the Admissions page). Returns how many moved each way.
   */
  static async moveToAdmissions(identifier: string, scope: StaffScope) {
    const existing = await findScoped(EntranceTest, "entranceCode", identifier, scope, "entrance test");
    const test = this.present(existing);
    let joined = 0, rejected = 0, pending = 0;
    const candidates = [...existing.candidates];
    for (const [index, candidate] of test.candidates.entries()) {
      if (candidate.result === "pending") { pending++; continue; }
      const status = candidate.result === "qualified" ? "joined" : "rejected";
      let code = candidate.enquiryCode;
      if (code) {
        await Admission.updateOne({ enquiryCode: code, adminId: existing.adminId }, { $set: { status, followUpDate: null } });
      } else {
        if (!candidate.phoneNumber) { pending++; continue; }
        const created = await this.newEnquiry(existing, candidate, status, candidate.source === "website" ? "website" : "walkIn");
        code = created.enquiryCode;
        candidates[index] = { ...candidates[index], enquiryCode: code };
      }
      if (status === "joined") joined++; else rejected++;
    }
    await EntranceTest.updateOne({ _id: existing._id }, { $set: { candidates } });
    return { joined, rejected, pending, entrance: this.present({ ...existing, candidates }) };
  }

  private static async newEnquiry(test: Record<string, any>, candidate: Record<string, any>, status: string, source: string, address: string | null = null) {
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        return await Admission.create({
          enquiryCode: generateSixDigitId(), workType: test.workType, adminId: test.adminId, studentName: candidate.studentName, parentName: candidate.parentName ?? null,
          countryCode: "+91", phoneNumber: candidate.phoneNumber, className: test.className, address, source, status,
          message: `Entrance test: ${test.name} (roll no. ${candidate.rollNo})`,
        });
      } catch (error) {
        if (!(error.code === 11000 && error.keyPattern?.enquiryCode) || attempt === 9) throw error;
      }
    }
    throw new Error("Unable to generate a unique enquiry ID");
  }

  // ---------------------------------------------------------------- Public website (no sign-in)

  private static publicTest(test: Record<string, any>) {
    return {
      entranceCode: test.entranceCode, name: test.name, className: test.className, date: test.date, startTime: test.startTime ?? null, endTime: test.endTime ?? null,
      venue: test.venue ?? null, maxMarks: test.maxMarks, instructions: test.instructions ?? null,
    };
  }

  /** Tests the institute opened for online registration that haven't happened yet. */
  static async openForRegistration(siteSlug: string) {
    const owner = await AdmissionService.findSiteOwner(siteSlug);
    const tests = await EntranceTest.find({ adminId: owner._id, registrationOpen: true, cancelled: false, date: { $gte: parseDay(todayKey()) } }).sort({ date: 1 }).lean();
    return tests.map(test => this.publicTest(test));
  }

  /**
   * A parent registers their child from the website: their open enquiry (same mobile) is refreshed or a new one is made,
   * the child is added as a candidate with the next roll number (once per mobile + name), and the owner is notified.
   */
  static async register(siteSlug: string, entranceCode: string, input: Record<string, any>) {
    const owner = await AdmissionService.findSiteOwner(siteSlug);
    const test = await EntranceTest.findOne({ adminId: owner._id, entranceCode: String(entranceCode) }).lean();
    if (!test || !test.registrationOpen || test.cancelled || new Date(test.date).toISOString().slice(0, 10) < todayKey()) {
      throw statusError("Registration for this test is closed. Please call the office.", HttpStatus.BAD_REQUEST);
    }
    const name = String(input.studentName).trim();
    const already = test.candidates.find(candidate => candidate.phoneNumber === input.phoneNumber && candidate.studentName.toLowerCase() === name.toLowerCase());
    if (already) return { rollNo: already.rollNo, studentName: already.studentName, alreadyRegistered: true, test: this.publicTest(test) };
    // The parent's enquiry for this class (website form logic: refresh an open one, else a new one).
    const { enquiry } = await AdmissionService.submitPublicEnquiry(siteSlug, {
      studentName: name, parentName: input.parentName, countryCode: "+91", phoneNumber: input.phoneNumber, className: test.className,
      address: input.address, message: `Registered online for the entrance test: ${test.name}`,
    }, { notify: false });
    const used = new Set(test.candidates.map(candidate => candidate.rollNo));
    let next = test.candidates.length + 1, rollNo = "";
    do { rollNo = `E-${test.entranceCode}-${String(next++).padStart(3, "0")}`; } while (used.has(rollNo));
    const candidate = { rollNo, enquiryCode: enquiry.enquiryCode, studentName: name, parentName: input.parentName, phoneNumber: input.phoneNumber, marks: null, remarks: null, source: "website" };
    // Only add when no one took this enquiry's place in the meantime.
    const added = await EntranceTest.updateOne({ _id: test._id, "candidates.enquiryCode": { $ne: enquiry.enquiryCode } }, { $push: { candidates: candidate } });
    if (!added.modifiedCount) {
      const fresh = await EntranceTest.findById(test._id).lean();
      const existing = fresh?.candidates.find(item => item.enquiryCode === enquiry.enquiryCode);
      return { rollNo: existing?.rollNo ?? rollNo, studentName: existing?.studentName ?? name, alreadyRegistered: true, test: this.publicTest(test) };
    }
    void NotificationService.notify(NotificationService.owner(owner._id), {
      type: "entrance", adminId: owner._id, link: "/client/entrance",
      title: `New entrance registration: ${name}`, body: `${test.name} · ${test.className} · roll no. ${rollNo}`,
    });
    return { rollNo, studentName: name, alreadyRegistered: false, test: this.publicTest(test) };
  }

  /** Admit card (and result, once published) for roll no. + the mobile used at registration. */
  static async lookup(siteSlug: string, input: Record<string, any>) {
    const owner = await AdmissionService.findSiteOwner(siteSlug);
    const rollNo = String(input.rollNo).trim().toUpperCase();
    const test = await EntranceTest.findOne({ adminId: owner._id, "candidates.rollNo": rollNo }).lean();
    const candidate = test?.candidates.find(item => item.rollNo === rollNo);
    if (!test || !candidate || candidate.phoneNumber !== input.phoneNumber) throw statusError("No registration found for this roll number and mobile number.", HttpStatus.NOT_FOUND);
    const presented = this.present(test).candidates.find(item => item.rollNo === rollNo)!;
    return {
      rollNo, studentName: candidate.studentName, parentName: candidate.parentName ?? null, cancelled: test.cancelled, test: this.publicTest(test),
      result: test.resultsPublished && presented.marks != null ? { marks: presented.marks, maxMarks: test.maxMarks, result: presented.result, rank: presented.rank, remarks: presented.remarks ?? null } : null,
      resultsPublished: test.resultsPublished,
    };
  }
}
