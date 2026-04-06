import { test, expect } from "../../../src/core/testBase";
import { getEnv } from "../../../src/config/env";
import { generateUniqueId } from "../../../src/utils/test-helpers";
import * as CREATION_DATA from "../../../Data/tenant-management/tenant-creation-data.json";

test.use({ storageState: ".auth/superadmin-session.json" });

test.describe("Tenant Management: Creation workflows @tenant-management @superadmin", () => {
    let authToken: string;
    let createdTenantIds: string[] = [];

    test.beforeEach(async ({ page, superAdminAuth, tenantsPage }) => {
        // Auth state is injected automatically by Playwright Projects
        authToken = superAdminAuth.authToken;

        // Navigate directly to Tenants page
        await tenantsPage.goto();

        // Background Response Listener to capture created tenant IDs for automated cleanup
        page.on("response", async (response) => {
            const url = response.url();
            const method = response.request().method();

            // Only capture POST requests to /tenants that result in 201 Created
            if (url.includes("/v1/tenants") && method === "POST" && response.status() === 201) {
                try {
                    const body = await response.json().catch(() => null);
                    if (body && body.data && body.data._id) {
                        const id = body.data._id;
                        if (!createdTenantIds.includes(id)) {
                            createdTenantIds.push(id);
                        }
                    }
                } catch (e: any) {
                    // Silence capture errors
                }
            }
        });
    });

    test.afterEach(async ({ tenantService }) => {
        await test.step("Cleanup API database", async () => {
            if (createdTenantIds.length === 0) return;

            for (const id of createdTenantIds) {
                try {
                    await tenantService.deleteTenant(id, authToken);
                } catch (e: any) {
                    // Silence cleanup errors
                }
            }
            createdTenantIds = [];
        });
    });

    test.describe("Happy Paths", () => {
        for (const data of CREATION_DATA.happyPaths as any[]) {
            test(`Creation Success - ${data.testName}`, async ({ page, tenantsPage, tenantFormPage }) => {
                const uniqueSuffix = generateUniqueId();
                const tenantName = `${data.companyName}${uniqueSuffix}`;
                const subdomain = `${data.tenantPrefix}${uniqueSuffix}`;

                await tenantsPage.clickAddTenant();

                // Fill Company Details
                await tenantFormPage.companyNameInput.fill(tenantName);
                await tenantFormPage.subdomainInput.fill(subdomain);

                // Select Package
                await tenantFormPage.packageSelect.click();
                await page.getByRole('option', { name: data.package }).click();

                // Fill Address
                await tenantFormPage.addressStreetInput.fill(data.addressStreet || "Default Street 1");
                await tenantFormPage.addressZipCityInput.fill(data.addressZipCity || "1234 AB, NL");

                // Fill Contact Details
                await tenantFormPage.contactNameInput.fill(data.contactName);
                await tenantFormPage.contactPhoneInput.fill(data.phone || "0612345678");
                let email = data.contactEmail;
                if (email?.startsWith("env:")) email = getEnv(email.replace("env:", ""));
                await tenantFormPage.contactEmailInput.fill(email);

                if (data.sameBilling) {
                    await tenantFormPage.sameBillingAddressCheckbox.check();
                } else {
                    await tenantFormPage.sameBillingAddressCheckbox.uncheck();
                    if (data.billingStreet) await tenantFormPage.billingStreetInput.fill(data.billingStreet);
                    if (data.billingZipCity) await tenantFormPage.billingZipCityInput.fill(data.billingZipCity);
                    if (data.billingEmail) await tenantFormPage.invoiceEmailInput.fill(data.billingEmail);
                }

                if (data.poReference) {
                    await tenantFormPage.poReferenceInput.fill(data.poReference);
                }

                // Network stability wait to prevent flakiness
                // We wait for the request, but assert the status AFTER it resolves to get a better error message if it fails
                const responsePromise = page.waitForResponse(resp => resp.url().includes('/tenants') && resp.request().method() === 'POST');
                await tenantFormPage.submit();
                const response = await responsePromise;
                const body = await response.json().catch(() => ({}));

                if (response.status() === 201) {
                    if (body.data && body.data._id) {
                        createdTenantIds.push(body.data._id);
                    }
                }

                expect(response.status(), `Tenant creation failed! Body: ${JSON.stringify(body)}`).toBe(201);

                // Validation: Search for the newly created tenant to ensure it appears in the grid
                await tenantsPage.search(tenantName);
                await tenantsPage.expectTenantVisible(tenantName);
            });
        }
    });

    test.describe("Validation & Negative Paths", () => {
        for (const data of CREATION_DATA.validation as any[]) {
            test(`Creation Validation - ${data.testName}`, async ({ page, tenantsPage, tenantFormPage, tenantService }) => {
                await tenantsPage.clickAddTenant();

                // Dynamic baseline creation for real Duplicate validation testing
                const isDuplicateError =
                    data.expectedError === "Subdomein is al in gebruik" ||
                    data.expectedError === "Bedrijfsnaam is al in gebruik." ||
                    data.expectedError === "E-mailadres is al in gebruik.";

                if (isDuplicateError) {
                    await test.step("Generate real duplicate baseline via API", async () => {
                        const uniqueSuffix = generateUniqueId();
                        const dupCo = `DupCo_${uniqueSuffix}`;
                        const dupSub = `dup${uniqueSuffix}`;
                        const dupEmail = `dup_${uniqueSuffix}@example.com`;

                        let packageId = "";
                        try { packageId = await tenantService.fetchFirstPackageId(authToken); } catch (e) { }

                        // Payload must match the real API schema exactly
                        const payload = {
                            name: dupCo,
                            subdomain: dupSub,
                            package_id: packageId,
                            contact_details: {
                                name: "Duplicate Admin",
                                email: dupEmail,
                                phone: "0612345678"
                            },
                            address: {
                                street: "Test Street 1",
                                city: "Amsterdam",
                                postal_code: "1234AB",
                                country: "NL"
                            },
                            billing: {
                                invoice_email: dupEmail,
                                po_reference: ""
                            }
                        };

                        const response = await tenantService.createTenant(payload, authToken);
                        const newId = response?.data?._id || response?.data?.id || response?.data?.tenantId;
                        if (newId) createdTenantIds.push(newId);

                        // Overwrite the static test data with our newly generated real duplicate values
                        if (data.expectedError === "Subdomein is al in gebruik") data.tenantPrefix = dupSub;
                        if (data.expectedError === "Bedrijfsnaam is al in gebruik.") data.companyName = dupCo;
                        if (data.expectedError === "E-mailadres is al in gebruik.") data.contactEmail = dupEmail;
                    });
                }

                if (data.companyName !== undefined) await tenantFormPage.companyNameInput.fill(data.companyName);
                if (data.tenantPrefix !== undefined) await tenantFormPage.subdomainInput.fill(data.tenantPrefix);
                if (data.contactName !== undefined) await tenantFormPage.contactNameInput.fill(data.contactName);
                if (data.contactEmail !== undefined) {
                    let emailObj = data.contactEmail;
                    if (emailObj.startsWith("env:")) emailObj = getEnv(emailObj.replace("env:", ""));
                    await tenantFormPage.contactEmailInput.fill(emailObj);
                }
                if (data.phone !== undefined) await tenantFormPage.contactPhoneInput.fill(data.phone);

                if (data.package) {
                    await tenantFormPage.selectPackage(data.package);
                }

                if (data.sameBilling === false) {
                    await tenantFormPage.sameBillingAddressCheckbox.uncheck();
                    if (data.billingEmail !== undefined) await tenantFormPage.invoiceEmailInput.fill(data.billingEmail);
                }

                if (data.poReference !== undefined) {
                    await tenantFormPage.poReferenceInput.fill(data.poReference);
                }

                // --- Mocks for API-side validations ---


                // Reserved Subdomain - already validated client-side by Zod so this hits before reaching API
                // The Zod schema rejects reserved subdomains inline with 'Dit subdomein is gereserveerd'
                // No route mock needed - just submit and check the inline Zod error

                // Server Error (500) - must match ApiResponse shape: { success: false, message: "..." }
                if (data.expectedError === "Er is een technische fout opgetreden") {
                    await page.route("**/v1/tenants", route => {
                        if (route.request().method() === "POST") {
                            return route.fulfill({
                                status: 500,
                                contentType: "application/json",
                                body: JSON.stringify({
                                    success: false,
                                    message: "Er is een technische fout opgetreden",
                                    statusCode: 500
                                })
                            });
                        }
                        return route.continue();
                    });
                }

                const isAdvancedMock = /xss|max length|session expiry/i.test(data.testName);
                if (isAdvancedMock) {
                    await page.route("**/v1/tenants", route => {
                        if (route.request().method() === "POST") {
                            const status = data.testName.toLowerCase().includes("session expiry") ? 401 : 400;
                            return route.fulfill({
                                status,
                                contentType: "application/json",
                                body: JSON.stringify({ success: false, message: data.expectedError })
                            });
                        }
                        return route.continue();
                    });
                }

                await tenantFormPage.submit();

                const isToastError = /server error|xss|max length|session expiry|duplicate/i.test(data.testName);

                if (isToastError) {
                    if (data.testName.toLowerCase().includes("session expiry")) {
                        await expect(page).toHaveURL(/.*\/login/, { timeout: 15000 });
                        await expect(page.locator("body")).toContainText(data.expectedError, { timeout: 10000 });
                    } else {
                        await expect(page.locator("body")).toContainText(data.expectedError, { timeout: 15000 });
                    }
                } else {
                    const errorLocator = page.locator('.text-destructive, .text-red-500, [id*="-message"], [data-testid*="-error"]');
                    await expect(errorLocator.first(), "At least one validation error should be visible").toBeVisible({ timeout: 10000 });
                    await expect(page.locator("form")).toContainText(data.expectedError);
                }
            });
        }
    });

    test.describe("UI Interactions", () => {
        test("Cancel button redirects back to tenants list", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.cancel();
            await expect(page).toHaveURL(/.*\/tenants$/);
        });

        test("Back button redirects back to tenants list", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.backButton.click();
            await expect(page).toHaveURL(/.*\/tenants$/);
        });

        test("Form resets when navigating away and back", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.companyNameInput.fill("Reset Test");
            await tenantFormPage.backButton.click();
            await expect(page).toHaveURL(/.*\/tenants$/);
            await tenantsPage.clickAddTenant();
            await expect(tenantFormPage.companyNameInput).toHaveValue("");
        });

        test("Browser back button navigation", async ({ page, tenantsPage }) => {
            await tenantsPage.clickAddTenant();
            await expect(page).toHaveURL(/.*\/tenants\/new$/);
            await page.goBack();
            await expect(page).toHaveURL(/.*\/tenants\/?$/);
        });

        test("Billing address fields toggle visibility", async ({ tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await expect(tenantFormPage.billingStreetInput).not.toBeVisible();
            await tenantFormPage.sameBillingAddressCheckbox.uncheck();
            await expect(tenantFormPage.billingStreetInput).toBeVisible();
            await tenantFormPage.sameBillingAddressCheckbox.check();
            await expect(tenantFormPage.billingStreetInput).not.toBeVisible();
        });
    });

    test.describe("UI Accessibility & Navigation", () => {
        test("Required field indicators (*) are present in labels", async ({ tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            const companyLabel = await tenantFormPage.getLabelFor(tenantFormPage.companyNameInput);
            await expect(companyLabel, "Company label should have asterisk").toContainText("*");
            const emailLabel = await tenantFormPage.getLabelFor(tenantFormPage.contactEmailInput);
            await expect(emailLabel, "Email label should have asterisk").toContainText("*");
        });

        test("Keyboard navigation (Tab/Enter) allows form submission", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            const uniqueSuffix = generateUniqueId();
            const tenantName = `A11y_${uniqueSuffix}`;
            const subdomain = `vco${uniqueSuffix}`;
            const contactName = "Jan de Vries";
            const contactEmail = `jvries_${uniqueSuffix}@a11y.nl`;
            const billingEmail = `factuur_${uniqueSuffix}@a11y.nl`;

            await tenantFormPage.fillFormWithKeyboard({
                companyName: tenantName,
                subdomain: subdomain,
                contactName: contactName,
                contactEmail: contactEmail,
                package: "Tribe Plan",
                phone: "0612345678",
                billingEmail: billingEmail
            });
            await expect(page).toHaveURL(/.*\/tenants\/?$/, { timeout: 15000 });
        });

        test("Validation errors are linked via aria-describedby", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.submit();
            const errorLocator = page.locator('[id*="-error"], [id*="-message"]').first();
            await expect(errorLocator).toBeVisible();
            const errorId = await errorLocator.getAttribute("id") || "";

            const inputAria = await tenantFormPage.companyNameInput.getAttribute("aria-describedby") || "";
            const containerAria = await tenantFormPage.companyNameInput.locator('..').getAttribute("aria-describedby") || "";
            const combinedAria = `${inputAria} ${containerAria}`;

            expect(combinedAria, `Error message ID ${errorId} should be linked via aria-describedby`).toContain(errorId.split('-')[0]);
        });
    });

    test.describe("UI State & Resilience", () => {
        test("Form data is lost on page refresh (F5)", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.companyNameInput.fill("Persistence Test");
            await page.reload();
            await expect(tenantFormPage.companyNameInput).toHaveValue("");
        });

        test("Field values are retained after a validation error", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            const tenantName = "Persistence_Error";
            await tenantFormPage.companyNameInput.fill(tenantName);
            await tenantFormPage.subdomainInput.fill("perstest");

            // Fill mandatory fields to ensure POST hits the mock
            await tenantFormPage.selectPackage("Tribe Plan");
            await tenantFormPage.contactNameInput.fill("Jan de Vries");
            await tenantFormPage.contactEmailInput.fill("jan@bedrijf.nl");

            // Mock a 400 error
            await page.route("**/v1/tenants", route =>
                route.fulfill({ status: 400, body: JSON.stringify({ message: "Validation Failed" }) })
            );

            await tenantFormPage.submit();
            await expect(page.locator("body")).toContainText("Validation Failed", { timeout: 15000 });

            // Verify values are still there
            await expect(tenantFormPage.companyNameInput).toHaveValue(tenantName);
            await expect(tenantFormPage.subdomainInput).toHaveValue("perstest");
        });

        test("Loading indicator and Double-submit prevention", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.companyNameInput.fill("DoubleSubmit");
            await tenantFormPage.subdomainInput.fill("doublesub");
            await tenantFormPage.selectPackage("Tribe Plan");
            await tenantFormPage.contactNameInput.fill("Double Admin");
            await tenantFormPage.contactEmailInput.fill("double@admin.com");

            let requestCount = 0;
            await page.route("**/v1/tenants", async (route) => {
                if (route.request().method() === "POST") {
                    requestCount++;
                    await page.waitForTimeout(2000); // Wait 2s to catch the loading state
                    await route.continue();
                    return;
                }
                await route.continue();
            });

            // Trigger submit twice rapidly
            await tenantFormPage.submitButton.click();

            // 1. Verify loading indicator (based on user image: button text becomes "Bezig...")
            const submitBtn = tenantFormPage.submitButton;
            await expect(submitBtn).toContainText("Bezig...");

            // Attempt second click during loader (should be safe due to debounce/prevention)
            await tenantFormPage.submitButton.click({ force: true }).catch(() => { });

            await expect(page).toHaveURL(/.*\/tenants\/?$/, { timeout: 15000 });
            expect(requestCount, "Only one POST request should have been sent").toBe(1);
        });
    });

    test.describe("API Integrations & Edge Cases", () => {
        test("Success verification uses exact API payload (ID check)", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            const uniqueSuffix = generateUniqueId();
            const tenantName = `V_${uniqueSuffix}`;

            // Intercept response to capture the generated ID
            const responsePromise = page.waitForResponse(resp =>
                resp.url().includes("/v1/tenants") && resp.request().method() === "POST",
                { timeout: 30000 }
            );
            await tenantFormPage.companyNameInput.fill(tenantName);
            await tenantFormPage.subdomainInput.fill(`vco${uniqueSuffix}`);
            await tenantFormPage.selectPackage("Tribe Plan");
            await tenantFormPage.contactNameInput.fill("Verify Admin");
            await tenantFormPage.contactEmailInput.fill(`verify_${uniqueSuffix}@corp.com`);
            await tenantFormPage.submit();
            const response = await responsePromise;
            const body = await response.json();
            const createdId = body.data?._id || body.data?.id;
            expect(createdId, "API should return a valid tenant ID").toBeTruthy();

            // Verify redirection
            await expect(page).toHaveURL(/.*\/tenants\/?$/);

            // Verify the specific tenant is visible in the grid with debounce wait
            await tenantsPage.search(tenantName);
            await page.waitForTimeout(1000);
            await tenantsPage.expectTenantVisible(tenantName);
        });

        test("API Failure: Timeout Handling", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            await tenantFormPage.companyNameInput.fill("TimeoutTest");
            await tenantFormPage.subdomainInput.fill("timeouttest");
            await tenantFormPage.selectPackage("Tribe Plan");
            await tenantFormPage.contactNameInput.fill("Timeout Admin");
            await tenantFormPage.contactEmailInput.fill("timeout@admin.com");

            await page.route("**/v1/tenants", route => route.abort('timedout'));

            await tenantFormPage.submit();
            // Verify UI handles the timeout gracefully (usually shows a generic error toast)
            await expect(page.locator("body")).toContainText(/fout|timeout|technische/i, { timeout: 15000 });
        });

        test("Trim leading and trailing spaces before submission", async ({ page, tenantsPage, tenantFormPage }) => {
            await tenantsPage.clickAddTenant();
            const uniqueSuffix = generateUniqueId();
            const rawName = `  Trim_${uniqueSuffix}  `;
            const expectedName = `Trim_${uniqueSuffix}`;

            let capturedPayload: any;
            await page.route("**/v1/tenants", async route => {
                if (route.request().method() === "POST") {
                    capturedPayload = route.request().postDataJSON();
                }
                await route.continue();
            });

            await tenantFormPage.companyNameInput.fill(rawName);
            await tenantFormPage.subdomainInput.fill(`trimsub${uniqueSuffix}`);
            await tenantFormPage.selectPackage("Tribe Plan");
            await tenantFormPage.contactNameInput.fill("Trim Admin");
            await tenantFormPage.contactEmailInput.fill(`trim${uniqueSuffix}@corp.com`);
            await tenantFormPage.submit();

            await expect(page).toHaveURL(/.*\/tenants\/?$/, { timeout: 15000 });
            expect(capturedPayload.name || capturedPayload.companyName).toBe(expectedName);
        });
    });

    test.describe("Unauthorized States", () => {
        test("Direct URL access without login redirects to login", async ({ browser }) => {
            const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
            const guestPage = await context.newPage();

            await guestPage.goto("/tenants/new");
            await expect(guestPage).toHaveURL(/.*\/login/, { timeout: 15000 });
            await context.close();
        });

        test("Non-SuperAdmin cannot access tenant creation", async ({ browser }) => {
            const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
            const standardUserPage = await context.newPage();

            // Mock a standard user role in localStorage before navigation
            await standardUserPage.addInitScript(() => {
                window.localStorage.setItem('user_role', 'CLIENT_USER');
                window.localStorage.setItem('user_email', 'user@client.nl');
            });

            await standardUserPage.goto("/tenants/new");
            await expect(standardUserPage).not.toHaveURL(/.*\/tenants\/studio/);
            await expect(standardUserPage).toHaveURL(/.*\/dashboard|.*\/login|.*\/unauthorized/);
            await context.close();
        });
    });
});
