import catchError from "../../middlewares/errors/catchError.mjs";
import responseHandler from "../../utils/responseHandler.mjs";
import { signedInUser } from "../auth/signedInUser.mjs";
import * as service from "./team.service.mjs";

const ok = (res, data) => res.status(200).json(responseHandler(200, "OK", data));
const owner = async (req) => service.studioOwner((await signedInUser(req)).id);

class TeamController {
  list = catchError(async (req, res) => ok(res, await service.listTeam(await owner(req))));

  add = catchError(async (req, res) => ok(res, await service.addMember(await owner(req), req.body?.email)));

  remove = catchError(async (req, res) => ok(res, await service.removeMember(await owner(req), req.params.id)));

  // Runs before the per-row send limit, so only the row's own owner can use that limit up
  findWaiting = catchError(async (req, res, next) => {
    req.teamOwner = await owner(req);
    req.teamMember = await service.waitingMember(req.teamOwner, req.params.id);
    next();
  });

  resend = catchError(async (req, res) => {
    await service.sendInvite(req.teamOwner, req.teamMember.email);
    ok(res, await service.listTeam(req.teamOwner));
  });
}

export default new TeamController();
