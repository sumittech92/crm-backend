import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { AuthClass, MAX_FAILED_LOGINS } from "../services/Auth/auth.js";
import AuthModel from "../model/Auth/auth.js";
import { sendErrorResponse, sendSuccessResponse } from "../utilis/response.js";
import { SampleDataService } from "../services/sample/sampleData.js";
import HttpStatus from "http-status-codes";
import { isValidDomain, normalizeDomain } from "../utilis/domain.js";
import { SUSPENDED_MESSAGE, instituteAccessFor } from "../utilis/moduleAccess.js";

const allowedRoles = ["superAdmin", "admin", "teacher", "student", "parent"];

const normalizeEmail = (email: string) => email.trim().toLowerCase();
const normalizePhone = (countryCode: string, phoneNumber: string) => `${countryCode.trim()}${phoneNumber.trim()}`;

const createAccount = async (req, res, role: "student" | "admin" | "superAdmin", message: string) => {
  try {
    const { fullName, email, password, countryCode, phoneNumber, workType, instituteName } = req.body;
    if (role === "admin" && !["school", "coaching"].includes(workType)) {
      return sendErrorResponse(res, "Work type must be school or coaching", HttpStatus.BAD_REQUEST);
    }
    const normalizedEmail = normalizeEmail(email);
    const normalizedPhone = phoneNumber.trim();
    if (await AuthModel.exists({ email: normalizedEmail, isDeleted: false })) {
      return sendErrorResponse(res, "Email already exists", HttpStatus.CONFLICT);
    }
    if (await AuthModel.exists({ phoneNumber: normalizedPhone, isDeleted: false })) {
      return sendErrorResponse(res, "Phone number already exists", HttpStatus.CONFLICT);
    }
    const user = await AuthClass.create({
      fullName, email: normalizedEmail, password: await AuthClass.hashSecret(password),
      countryCode, phoneNumber: normalizedPhone, role, workType, instituteName,
    });
    // New owners start with one sample record in each module (failures are logged, never block the account).
    if (role === "admin") {
      const baseUrl = process.env.PUBLIC_BASE_URL?.replace(/\/$/, "") || `${req.protocol}://${req.get("host")}`;
      await SampleDataService.seed({ _id: user._id, fullName: user.fullName, workType }, { baseUrl });
    }
    return sendSuccessResponse(res, message, user, HttpStatus.CREATED);
  } catch (error) {
    if (error.code === 11000) {
      const field = Object.keys(error.keyPattern ?? {})[0];
      return sendErrorResponse(res, field === "phoneNumber" ? "Phone number already exists" : "Email already exists", HttpStatus.CONFLICT);
    }
    console.error(`${role} creation error:`, error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

// Configure entries as email|countryCode|phoneNumber, separated by commas (maximum two).
export const createSuperAdmin = async (req, res) => {
  const allowlist = (process.env.SUPERADMIN_ALLOWLIST ?? "")
    .split(",")
    .map((entry) => entry.trim().split("|"))
    .filter(([email, countryCode, phoneNumber]) => email && countryCode && phoneNumber);
  if (allowlist.length === 0 || allowlist.length > 2) {
    return sendErrorResponse(res, "Super-admin bootstrap is not configured", HttpStatus.SERVICE_UNAVAILABLE);
  }
  const email = normalizeEmail(req.body.email);
  const phone = normalizePhone(req.body.countryCode, req.body.phoneNumber);
  const isAllowed = allowlist.some(([allowedEmail, countryCode, phoneNumber]) =>
    normalizeEmail(allowedEmail) === email && normalizePhone(countryCode, phoneNumber) === phone,
  );
  if (!isAllowed) {
    return sendErrorResponse(res, "This email and phone are not authorized for super-admin setup", HttpStatus.FORBIDDEN);
  }
  return createAccount(req, res, "superAdmin", "Super-admin account created");
};

export const register = async (req, res) => createAccount(req, res, "student", "Registration successful");
export const createAdmin = async (req, res) => createAccount(req, res, "admin", "Admin account created");
export const login = async (req, res) => {
  try {
    const { email, phoneNumber, countryCode, password } = req.body;
    const user = await AuthClass.findForLogin({ email, phoneNumber, countryCode });
    if (!user) {
      return sendErrorResponse(res, "Invalid email/phone number or password", HttpStatus.UNAUTHORIZED);
    }
    if (user.isBlocked) {
      return sendErrorResponse(res, "Your account is blocked by Admin", HttpStatus.FORBIDDEN);
    }
    if (!(await AuthClass.verifySecret(password, user.password))) {
      // Super admins are never locked out: nobody could unblock them.
      if (user.role === "superAdmin") {
        return sendErrorResponse(res, "Invalid email/phone number or password", HttpStatus.UNAUTHORIZED);
      }
      const attempts = await AuthClass.recordFailedLogin(user._id);
      if (attempts >= MAX_FAILED_LOGINS) {
        return sendErrorResponse(res, "Your account is blocked after too many wrong passwords. Contact the Super Admin to unblock it.", HttpStatus.FORBIDDEN);
      }
      const left = MAX_FAILED_LOGINS - attempts;
      const warning = left <= 3 ? ` ${left} attempt${left === 1 ? "" : "s"} left before your account is blocked.` : "";
      return sendErrorResponse(res, `Invalid email/phone number or password.${warning}`, HttpStatus.UNAUTHORIZED);
    }
    if (!allowedRoles.includes(user.role)) {
      return sendErrorResponse(res, "Invalid user role", HttpStatus.FORBIDDEN);
    }
    const access = await instituteAccessFor(user);
    if (access.suspended) return sendErrorResponse(res, SUSPENDED_MESSAGE, HttpStatus.FORBIDDEN);
    if (!process.env.SECRET_KEY) {
      return sendErrorResponse(res, "Authentication is not configured", HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const accessToken = jwt.sign(
      { userId: user._id.toString(), role: user.role },
      process.env.SECRET_KEY,
      { expiresIn: "1d" },
    );
    await AuthClass.updateAccessToken(user._id, accessToken);
    const safeUser = { ...user, workType: await AuthClass.resolveWorkType(user), siteSlug: await AuthClass.ensureSiteSlug(user), failedLoginAttempts: 0, disabledModules: access.disabledModules, profileImage: await AuthClass.profilePhotoFor(user) };
    delete safeUser.password;
    delete safeUser.accessToken;
    return sendSuccessResponse(res, "Login successful", { user: safeUser, accessToken });
  } catch (error) {
    console.error("Login error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const user = await AuthClass.findByPhone(req.body.phoneNumber);
    if (!user) {
      return sendErrorResponse(res, "Phone number not found", HttpStatus.NOT_FOUND);
    }
    if (!process.env.SECRET_KEY) {
      return sendErrorResponse(res, "Authentication is not configured", HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const otp = AuthClass.createOtp();
    await AuthClass.storeResetOtp(user._id, await AuthClass.hashSecret(otp));

    const accessToken = jwt.sign(
      {
        id: user._id.toString(),
        role: user.role,
        otp,
        tokenType: "password_reset",
      },
      process.env.SECRET_KEY,
      { expiresIn: "10m" },
    );

    return sendSuccessResponse(res, "Password reset OTP generated", { accessToken });
  } catch (error) {
    console.error("Forgot password error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const verifyOtp = async (req, res) => {
  try {
    if (!process.env.SECRET_KEY) {
      return sendErrorResponse(res, "Authentication is not configured", HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const resetToken = req.headers.accesstoken || req.headers.authorization?.replace(/^Bearer\s+/i, "");
    const { otp } = req.body;
    if (!resetToken) {
      return sendErrorResponse(res, "Access token is required", HttpStatus.BAD_REQUEST);
    }
    const decoded = jwt.verify(resetToken, process.env.SECRET_KEY);
    if (decoded.tokenType !== "password_reset" || decoded.otp !== otp) {
      return sendErrorResponse(res, "Invalid reset token or OTP", HttpStatus.UNAUTHORIZED);
    }

    const isValid = await AuthClass.verifyResetOtp(decoded.id, decoded.role, otp);
    if (!isValid) {
      return sendErrorResponse(res, "Invalid or expired OTP", HttpStatus.UNAUTHORIZED);
    }

    const accessToken = jwt.sign(
      {
        id: decoded.id,
        role: decoded.role,
        otp,
        tokenType: "password_reset_verified",
      },
      process.env.SECRET_KEY,
      { expiresIn: "10m" },
    );

    return sendSuccessResponse(res, "OTP verified successfully", {
      id: decoded.id,
      role: decoded.role,
      accessToken,
    });
  } catch (error) {
    if (error.name === "TokenExpiredError" || error.name === "JsonWebTokenError") {
      return sendErrorResponse(res, "Invalid or expired reset token", HttpStatus.UNAUTHORIZED);
    }
    console.error("OTP verification error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};
export const resetPassword = async (req, res) => {
  try {
    if (!process.env.SECRET_KEY) {
      return sendErrorResponse(res, "Authentication is not configured", HttpStatus.INTERNAL_SERVER_ERROR);
    }

    const accessToken = req.headers.accesstoken || req.headers.authorization?.replace(/^Bearer\s+/i, "");
    if (!accessToken) {
      return sendErrorResponse(res, "Access token is required", HttpStatus.BAD_REQUEST);
    }

    const decoded = jwt.verify(accessToken, process.env.SECRET_KEY);
    if (decoded.tokenType !== "password_reset_verified" || !decoded.id || !decoded.role || !decoded.otp) {
      return sendErrorResponse(res, "Invalid reset token", HttpStatus.UNAUTHORIZED);
    }

    const passwordHash = await AuthClass.hashSecret(req.body.newPassword);
    const didReset = await AuthClass.completePasswordReset(
      decoded.id,
      decoded.role,
      decoded.otp,
      passwordHash,
    );
    if (!didReset) {
      return sendErrorResponse(res, "OTP must be verified and not expired", HttpStatus.BAD_REQUEST);
    }
    return sendSuccessResponse(res, "Password reset successful", {});
  } catch (error) {
    if (error.name === "TokenExpiredError" || error.name === "JsonWebTokenError") {
      return sendErrorResponse(res, "Invalid or expired reset token", HttpStatus.UNAUTHORIZED);
    }
    console.error("Reset password error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!(await AuthClass.changePassword(req.userData._id, currentPassword, newPassword))) {
      return sendErrorResponse(res, "Current password is incorrect", HttpStatus.BAD_REQUEST);
    }
    return sendSuccessResponse(res, "Password changed successfully", {});
  } catch (error) {
    console.error("Change password error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const listUsers = async (req, res) => {
  try {
    const users = await AuthClass.listUsers({
      role: req.query.role as string | undefined,
      status: req.query.status as string | undefined,
      search: req.query.search as string | undefined,
    });
    return sendSuccessResponse(res, "Users retrieved successfully", users);
  } catch (error) {
    console.error("User list error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const setUserBlocked = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
      return sendErrorResponse(res, "Invalid user ID", HttpStatus.BAD_REQUEST);
    }
    const user = await AuthClass.setBlocked(req.params.userId, req.body.isBlocked);
    if (!user) return sendErrorResponse(res, "User not found", HttpStatus.NOT_FOUND);
    return sendSuccessResponse(res, req.body.isBlocked ? "User blocked" : "User unblocked", user);
  } catch (error) {
    console.error("User block error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const setUserDomain = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
      return sendErrorResponse(res, "Invalid user ID", HttpStatus.BAD_REQUEST);
    }
    const customDomain = normalizeDomain(req.body.customDomain);
    if (customDomain && !isValidDomain(customDomain)) {
      return sendErrorResponse(res, "Enter a valid domain, e.g. sunriseclasses.in", HttpStatus.BAD_REQUEST);
    }
    const user = await AuthClass.setCustomDomain(req.params.userId, customDomain);
    if (!user) return sendErrorResponse(res, "Owner not found", HttpStatus.NOT_FOUND);
    return sendSuccessResponse(res, customDomain ? "Website domain saved" : "Website domain removed", user);
  } catch (error) {
    if (error.statusCode === HttpStatus.CONFLICT || error.code === 11000) {
      return sendErrorResponse(res, "This domain is already used by another institute", HttpStatus.CONFLICT);
    }
    console.error("User domain error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

/** Super Admin: turn modules off / on for an owner's institute. */
export const setUserModules = async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.userId)) {
      return sendErrorResponse(res, "Invalid user ID", HttpStatus.BAD_REQUEST);
    }
    const user = await AuthClass.setDisabledModules(req.params.userId, req.body.disabledModules);
    if (!user) return sendErrorResponse(res, "Owner not found", HttpStatus.NOT_FOUND);
    return sendSuccessResponse(res, "Module access saved", user);
  } catch (error) {
    console.error("User modules error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

/** The signed-in user's turned-off modules, so open sessions pick up Super Admin changes without signing in again. */
export const getMyModules = async (req, res) => {
  try {
    return sendSuccessResponse(res, "Modules retrieved successfully", { disabledModules: (await instituteAccessFor(req.userData)).disabledModules });
  } catch (error) {
    console.error("My modules error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};

export const logout = async (req, res) => {
  try {
    await AuthClass.clearAccessToken(req.userData._id);
    return sendSuccessResponse(res, "Logout successful", {});
  } catch (error) {
    console.error("Logout error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};









// The signed-in owner's public website address, for the Website page's preview / share link.
export const getMySite = async (req, res) => {
  try {
    if (req.role !== "admin") return sendErrorResponse(res, "Only an Owner has a public website", HttpStatus.FORBIDDEN);
    const siteSlug = await AuthClass.ensureSiteSlug(req.userData);
    return sendSuccessResponse(res, "Website retrieved successfully", { siteSlug, instituteName: req.userData.instituteName || req.userData.fullName, workType: req.userData.workType });
  } catch (error) {
    console.error("Website lookup error:", error);
    return sendErrorResponse(res, "Something went wrong", HttpStatus.INTERNAL_SERVER_ERROR);
  }
};
