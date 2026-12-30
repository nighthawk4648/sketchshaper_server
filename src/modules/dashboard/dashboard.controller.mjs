import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import { runChecks } from "./checks.mjs";
import { googleReport } from "./google/reports.mjs";
import * as reports from "./reports.mjs";
import { nowReport, visitorsReport } from "./visitReports.mjs";

const ok = (res, message, data) => res.status(200).json(responseHandler(200, message, data));
const may = (req, area) => req.admin.areas.includes(area);

class DashboardController {
  summary = catchError(async (req, res) => ok(res, "Summary retrieved", await reports.summaryReport()));

  overview = catchError(async (req, res) => ok(res, "Overview retrieved", await reports.overviewReport({ days: req.query.days })));

  make = catchError(async (req, res) => ok(res, "What to make retrieved", await reports.makeReport()));

  visitors = catchError(async (req, res) => ok(res, "Visitor numbers retrieved", await visitorsReport({ days: req.query.days })));

  now = catchError(async (req, res) => ok(res, "Visitors right now retrieved", await nowReport()));

  google = catchError(async (req, res) => ok(res, "Google numbers retrieved", await googleReport({ days: req.query.days })));

  promote = catchError(async (req, res) => ok(res, "Where to promote retrieved", await reports.promoteReport({ days: req.query.days })));

  paid = catchError(async (req, res) =>
    ok(res, "Payment numbers retrieved", await reports.paidReport({ days: req.query.days, withMembers: may(req, "members") })),
  );

  messages = catchError(async (req, res) =>
    ok(
      res,
      "Message numbers retrieved",
      await reports.messagesReport({ days: req.query.days, withMembers: may(req, "members"), withMessages: may(req, "messages") }),
    ),
  );

  errors = catchError(async (req, res) => ok(res, "Errors retrieved", await reports.errorsReport({ days: req.query.days })));

  checks = catchError(async (req, res) => ok(res, "Checks done", { checks: await runChecks() }));

  goal = catchError(async (req, res) => ok(res, "Goal saved", await reports.setGoal(req.body)));

  job = catchError(async (req, res) => ok(res, "Job saved", await reports.setJob(req.params.part, req.body)));

  solve = catchError(async (req, res) => ok(res, "Error saved", await reports.setSolved(req.params.id, req.body)));
}

export default new DashboardController();
