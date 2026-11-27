/* ============================================================
   js/booking-pay.js — M-Pesa payments for service bookings

   Include after api.js and before dashboard.js.

   Local development:
     Frontend: http://localhost:3000
     Backend:  http://localhost:4050

   If deploying separately, set this before loading this file:
     window.BOOKING_PAYMENTS_API_BASE = "https://your-backend.example.com/api";
   ============================================================ */
(function () {
  "use strict";

  function apiRoot() {
    const configured = String(
      window.BOOKING_PAYMENTS_API_BASE || ""
    ).trim();

    if (configured) {
      const base = configured.replace(/\/+$/, "");
      return /\/api$/i.test(base) ? base : base + "/api";
    }

    const host = window.location.hostname;
    const isLocal =
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1";

    if (isLocal && window.location.port !== "4050") {
      return window.location.protocol + "//" + host + ":4050/api";
    }

    const existing =
      window.API_BASE ||
      window.API_URL ||
      (window.Api &&
        (window.Api.BASE_URL || window.Api.baseUrl || window.Api.base)) ||
      "";

    const base = String(existing).trim().replace(/\/+$/, "");
    if (!base) return "/api";
    return /\/api$/i.test(base) ? base : base + "/api";
  }

  function token() {
    try {
      const user = JSON.parse(localStorage.getItem("asc_user") || "null");
      if (user && user.token) return user.token;
    } catch (_) {
      // Ignore invalid local storage data.
    }

    return (
      localStorage.getItem("asc_token") ||
      localStorage.getItem("token") ||
      sessionStorage.getItem("asc_token") ||
      sessionStorage.getItem("token") ||
      ""
    );
  }

  async function call(path, method, body) {
    const headers = { Accept: "application/json" };
    const authToken = token();

    if (authToken) {
      headers.Authorization = "Bearer " + authToken;
    }
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
    }

    const response = await fetch(apiRoot() + path, {
      method: method,
      headers: headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });

    const data = await response.json().catch(function () {
      return {};
    });

    if (!response.ok) {
      throw new Error(
        data.error ||
          "Request failed (" +
            response.status +
            "). Check the API at " +
            apiRoot()
      );
    }

    return data;
  }

  function money(amount) {
    const value = Number(amount);
    return (
      "KES " +
      (Number.isFinite(value) ? value : 0).toLocaleString("en-KE")
    );
  }

  function buttonHtml(booking) {
    if (booking.paymentStatus === "paid") {
      return (
        '<span class="badge badge--ok">Paid ' +
        money(booking.amount) +
        (booking.mpesaReceipt ? " · " + booking.mpesaReceipt : "") +
        "</span>"
      );
    }

    if (
      booking.status === "confirmed" ||
      booking.status === "in_progress"
    ) {
      return booking.amount
        ? '<span class="muted">Quoted ' +
            money(booking.amount) +
            " · pay when the job is done</span>"
        : "";
    }

    if (booking.status !== "completed") return "";

    if (!booking.amount) {
      return (
        '<span class="muted">' +
        "Waiting for the vendor to set the amount</span>"
      );
    }

    if (booking.paymentStatus === "pending") {
      return (
        '<button class="btn btn--ghost" data-pay-check="' +
        booking.id +
        '">Check payment</button>'
      );
    }

    return (
      '<button class="btn btn--accent" data-pay="' +
      booking.id +
      '">Pay ' +
      money(booking.amount) +
      " with M-Pesa</button>" +
      (booking.paymentStatus === "failed"
        ? ' <span class="muted">' +
          "Last attempt was reported as failed. Check your M-Pesa " +
          "messages before retrying.</span>"
        : "")
    );
  }

  function showCheckButton(button, bookingId) {
    if (!button) return;
    button.disabled = false;
    button.textContent = "Check payment";
    button.removeAttribute("data-pay");
    button.setAttribute("data-pay-check", bookingId);
  }

  function delay(milliseconds) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, milliseconds);
    });
  }

  async function poll(bookingId, button, tries) {
    let attempt = Number(tries) || 0;
    let failedChecks = 0;

    while (true) {
      let status;

      try {
        status = await call(
          "/booking-payments/" +
            encodeURIComponent(bookingId) +
            "/status",
          "GET"
        );
      } catch (error) {
        console.error("[booking-pay] status check failed:", error);

        if (attempt >= 20) {
          showCheckButton(button, bookingId);
          return;
        }

        attempt += 1;
        await delay(4000);
        continue;
      }

      if (status.paymentStatus === "paid") {
        alert(
          "Payment confirmed." +
            (status.receipt
              ? " M-Pesa receipt: " + status.receipt
              : " Check your M-Pesa message for the receipt.")
        );
        window.location.reload();
        return;
      }

      if (status.paymentStatus === "failed") {
        /*
         * A callback can arrive before other payment updates settle.
         * Ask the status endpoint again a few times. Never turn a failed
         * result into success in the browser; only the backend can confirm it.
         */
        failedChecks += 1;

        if (failedChecks >= 4) {
          showCheckButton(button, bookingId);
          alert(
            "Safaricom has reported this attempt as failed. If you received " +
              "an M-Pesa confirmation message, do not pay again yet. Press " +
              '"Check payment" or verify the receipt with your M-Pesa statement.'
          );
          return;
        }

        await delay(4000);
        continue;
      }

      if (attempt >= 20) {
        showCheckButton(button, bookingId);
        return;
      }

      attempt += 1;
      await delay(4000);
    }
  }

  function bind(root) {
    (root || document).addEventListener("click", async function (event) {
      const target = event.target;
      if (!target || typeof target.closest !== "function") return;

      const payButton = target.closest("[data-pay]");
      const checkButton = target.closest("[data-pay-check]");

      if (!payButton && !checkButton) return;

      try {
        if (payButton) {
          const bookingId = payButton.dataset.pay;
          const phone = window.prompt(
            "M-Pesa number to charge (leave blank to use your booking number):",
            ""
          );

          if (phone === null) return;

          payButton.disabled = true;
          payButton.textContent = "Sending prompt…";

          const result = await call(
            "/booking-payments/" +
              encodeURIComponent(bookingId) +
              "/pay",
            "POST",
            phone.trim() ? { phone: phone.trim() } : {}
          );

          alert(
            result.message ||
              "Check your phone and enter your M-Pesa PIN."
          );

          payButton.textContent = "Waiting for PIN…";
          await poll(bookingId, payButton, 0);
          return;
        }

        const bookingId = checkButton.dataset.payCheck;
        checkButton.disabled = true;
        checkButton.textContent = "Checking…";
        await poll(bookingId, checkButton, 0);
      } catch (error) {
        console.error("[booking-pay] payment request failed:", error);
        alert(error.message || "The payment request failed.");

        if (payButton) {
          payButton.disabled = false;
          payButton.textContent = "Pay with M-Pesa";
        }

        if (checkButton) {
          checkButton.disabled = false;
          checkButton.textContent = "Check payment";
        }
      }
    });
  }

  async function askAmount(label, existingAmount) {
    const value = window.prompt(label, existingAmount || "");
    if (value === null) return null;

    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 150000) {
      alert("Enter an amount between 1 and 150,000.");
      return null;
    }

    return amount;
  }

  async function confirmWithAmount(bookingId, existingAmount) {
    const amount = await askAmount(
      "Amount you will charge for this job (KES):",
      existingAmount
    );
    if (amount === null) return null;

    return call(
      "/bookings/" + encodeURIComponent(bookingId),
      "PATCH",
      {
        status: "confirmed",
        amount: amount,
      }
    );
  }

  async function completeWithAmount(bookingId, existingAmount) {
    const amount = await askAmount(
      "Final amount for this job (KES):",
      existingAmount
    );
    if (amount === null) return null;

    return call(
      "/bookings/" + encodeURIComponent(bookingId),
      "PATCH",
      {
        status: "completed",
        amount: amount,
      }
    );
  }

  window.BookingPay = {
    buttonHtml: buttonHtml,
    bind: bind,
    confirmWithAmount: confirmWithAmount,
    completeWithAmount: completeWithAmount,
  };
})();