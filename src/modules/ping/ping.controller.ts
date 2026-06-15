import { Controller, Get } from "@nestjs/common";
import { Public } from "../auth/decorators/public.decorator";

@Public()
@Controller("ping")
export class PingController {
    @Get()
    ping() {
        return { message: "pong" };
    }
}