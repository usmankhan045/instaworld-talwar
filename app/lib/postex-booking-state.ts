export function isPostExBookingActive(status: string, remoteCancellationConfirmed = false) {
  return !["cancelled", "definite_failure"].includes(status) &&
    !(status === "booked" && remoteCancellationConfirmed);
}
