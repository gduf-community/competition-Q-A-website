import { integer, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from "drizzle-orm/pg-core";
import { userStatusEnum } from "./enums";

export const users = pgTable(
  "user",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 100 }).notNull(),
    email: varchar("email", { length: 255 }).notNull(),
    emailHash: varchar("email_hash", { length: 64 }),
    emailMasked: varchar("email_masked", { length: 255 }),
    emailCiphertext: text("email_ciphertext"),
    emailVerified: timestamp("email_verified", { withTimezone: true }),
    image: text("image"),
    passwordHash: text("password_hash"),
    sessionVersion: integer("session_version").default(0).notNull(),
    studentNo: varchar("student_no", { length: 64 }),
    studentNoHash: varchar("student_no_hash", { length: 64 }),
    studentNoCiphertext: text("student_no_ciphertext"),
    college: varchar("college", { length: 120 }),
    className: varchar("class_name", { length: 120 }),
    major: varchar("major", { length: 120 }),
    grade: varchar("grade", { length: 64 }),
    phone: varchar("phone", { length: 64 }),
    phoneHash: varchar("phone_hash", { length: 64 }),
    phoneCiphertext: text("phone_ciphertext"),
    analyticsStudentKind: varchar("analytics_student_kind", { length: 16, enum: ["student", "teacher", "unknown", "test"] }).default("unknown").notNull(),
    status: userStatusEnum("status").default("active").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => ({
    emailUnique: uniqueIndex("user_email_unique").on(table.email),
    emailHashUnique: uniqueIndex("user_email_hash_unique").on(table.emailHash),
  }),
);
