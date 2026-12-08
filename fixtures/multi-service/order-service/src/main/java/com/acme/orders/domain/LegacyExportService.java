package com.acme.orders.domain;

import org.springframework.stereotype.Service;

/** Old CSV export, no longer wired to any endpoint. */
@Service
public class LegacyExportService {
    public String exportCsv() { return "id,total"; }
}
